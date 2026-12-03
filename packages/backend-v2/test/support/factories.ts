/** Ports of the Django tests' factory_boy factories. */
import {eq, sql} from 'drizzle-orm';
import {
  entryReuses,
  type Tag,
  type TagTextEntry,
  type TextEntry,
  type TextEntryReused,
  tags,
  tagsEntries,
  textEntries,
  type User,
  users,
} from '../../src/db/schema';
import {now} from '../../src/lib/clock';
import {OrderedModel} from '../../src/lib/ordered';
import {searchColumns} from '../../src/lib/search';
import {tagOrdering} from '../../src/resources/orderings';
import {createUser, type SignIn} from '../../src/services/users';
import {db} from './db';

/** The user's active data version, read as the row is written. */
const activeVersion = (userId: number) =>
  sql<number>`(SELECT ${users.active_version} FROM ${users} WHERE ${users.id} = ${userId})`;

/** `value`, which a factory just wrote or read, so is there. */
function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${what}`);
  }
  return value;
}

let sequence = 0;
const next = () => sequence++;

/** The login factories make accounts with: one whose request showed nothing. */
export const TEST_SIGN_IN: SignIn = {
  provider: 'github',
  ip: null,
  country: null,
  user_agent: null,
};

/**
 * UserFactory. New accounts start empty, but the tests ported from Django were
 * written against the example tags and entries its post_save signal gave every
 * user, so test users still get them (`seedExampleData`) unless `examples` is
 * false.
 */
export async function userFactory(
  overrides: {username?: string; email?: string} = {},
  {examples = true}: {examples?: boolean} = {}
): Promise<User> {
  const n = next();
  const user = await createUser(
    db(),
    overrides.username ?? `user-${n}`,
    overrides.email ?? `user-${n}@example.com`,
    TEST_SIGN_IN
  );
  if (examples) {
    await seedExampleData(user);
  }
  return user;
}

/** `user` made staff (`is_staff`), as stored. */
export async function makeStaff(user: User): Promise<User> {
  const [staff] = await db()
    .update(users)
    .set({is_staff: true})
    .where(eq(users.id, user.id))
    .returning();
  return defined(staff, 'the staff user');
}

/** UserFactory, for a staff account. */
export async function staffFactory(
  overrides: {username?: string; email?: string} = {},
  options: {examples?: boolean} = {}
): Promise<User> {
  return makeStaff(await userFactory(overrides, options));
}

const EXAMPLE_ENTRIES = [
  {
    subject: 'close all postgres connections other than the current one',
    body:
      'SELECT pg_terminate_backend(pg_stat_activity.pid)\n' +
      'FROM pg_stat_activity\n' +
      'WHERE datname = current_database()\n' +
      'AND pid <> pg_backend_pid();\n',
  },
  {
    subject: 'show where a postgres session is originating from',
    body: "SELECT *\nFROM pg_stat_activity\nWHERE datname = 'postgres';",
  },
] as const;

const EXAMPLE_TAGS = [
  {name: 'example-postgres', order: 1},
  {name: 'example-tag-2', order: 2},
] as const;

/** [tag index, entry index, order] */
const EXAMPLE_JUNCTIONS = [
  [0, 0, 1],
  [0, 1, 2],
  [1, 1, 3],
] as const;

/**
 * The tags, entries and junctions Django's post_save signal created for each
 * new user. The junctions' insert triggers keep the counters and
 * date_last_used in step, as they did for the signal.
 */
async function seedExampleData(user: User): Promise<void> {
  const tagRows = [];
  for (const tag of EXAMPLE_TAGS) {
    const timestamp = now();
    const [row] = await db()
      .insert(tags)
      .values({
        ...tag,
        user_id: user.id,
        version: activeVersion(user.id),
        date_created: timestamp,
        date_updated: timestamp,
        date_last_used: timestamp,
      })
      .returning();
    tagRows.push(defined(row, 'an example tag'));
  }
  const entryRows = [];
  for (const entry of EXAMPLE_ENTRIES) {
    const timestamp = now();
    const [row] = await db()
      .insert(textEntries)
      .values({
        ...entry,
        ...searchColumns(entry),
        user_id: user.id,
        version: activeVersion(user.id),
        date_created: timestamp,
        date_updated: timestamp,
      })
      .returning();
    entryRows.push(defined(row, 'an example entry'));
  }
  for (const [tagIndex, entryIndex, order] of EXAMPLE_JUNCTIONS) {
    const timestamp = now();
    await db()
      .insert(tagsEntries)
      .values({
        tag_id: defined(tagRows[tagIndex], 'an example tag').id,
        text_entry_id: defined(entryRows[entryIndex], 'an example entry').id,
        user_id: user.id,
        version: activeVersion(user.id),
        order,
        date_created: timestamp,
        date_updated: timestamp,
      });
  }
}

export async function tagFactory(fields: {
  user: User;
  name?: string;
  order?: number;
  is_deleted?: boolean;
  client_id?: string;
}): Promise<Tag> {
  const timestamp = now();
  const [tag] = await db()
    .insert(tags)
    .values({
      name: fields.name ?? `tag-${next()}`,
      user_id: fields.user.id,
      version: activeVersion(fields.user.id),
      order:
        fields.order ??
        new OrderedModel(db(), tagOrdering).nextOrderSql(fields.user.id),
      is_deleted: fields.is_deleted ?? false,
      client_id: fields.client_id ?? null,
      date_created: timestamp,
      date_updated: timestamp,
      date_last_used: timestamp,
    })
    .returning();
  return defined(tag, 'the tag');
}

export async function textEntryFactory(fields: {
  user: User;
  subject?: string;
  body?: string;
  kind?: TextEntry['kind'];
  is_deleted?: boolean;
}): Promise<TextEntry> {
  const n = next();
  const timestamp = now();
  const subject = fields.subject ?? `subject-${n}`;
  const body = fields.body ?? `body-${n}`;
  const [entry] = await db()
    .insert(textEntries)
    .values({
      subject,
      body,
      ...searchColumns({subject, body}),
      ...(fields.kind === undefined ? {} : {kind: fields.kind}),
      user_id: fields.user.id,
      version: activeVersion(fields.user.id),
      is_deleted: fields.is_deleted ?? false,
      date_created: timestamp,
      date_updated: timestamp,
    })
    .returning();
  return defined(entry, 'the entry');
}

export async function tagTextEntryFactory(fields: {
  tag: Tag;
  text_entry: TextEntry;
  user: User;
  order?: number;
  is_deleted?: boolean;
}): Promise<TagTextEntry> {
  const timestamp = now();
  const [junction] = await db()
    .insert(tagsEntries)
    .values({
      tag_id: fields.tag.id,
      text_entry_id: fields.text_entry.id,
      user_id: fields.user.id,
      version: activeVersion(fields.user.id),
      order: fields.order ?? 0,
      is_deleted: fields.is_deleted ?? false,
      date_created: timestamp,
      date_updated: timestamp,
    })
    .returning();
  return defined(junction, 'the junction');
}

/** A fresh tag, entry, and junction linking them, all owned by `user`. */
export async function taggedEntryFactory(
  user: User,
  options: {order?: number; is_deleted?: boolean} = {}
): Promise<{tag: Tag; entry: TextEntry; junction: TagTextEntry}> {
  const tag = await tagFactory({user});
  const entry = await textEntryFactory({user});
  const junction = await tagTextEntryFactory({
    tag,
    text_entry: entry,
    user,
    ...options,
  });
  return {tag, entry, junction};
}

export async function textEntryReusedFactory(fields: {
  text_entry: TextEntry;
  user: User;
}): Promise<TextEntryReused> {
  const [reuse] = await db()
    .insert(entryReuses)
    .values({
      text_entry_id: fields.text_entry.id,
      user_id: fields.user.id,
      version: activeVersion(fields.user.id),
      date_created: now(),
    })
    .returning();
  return defined(reuse, 'the reuse');
}

/** A user with tags, entries (one public), taggings and reuses. */
export async function richUserFactory(): Promise<User> {
  const user = await userFactory({}, {examples: false});
  const shell = await tagFactory({user, name: 'shell'});
  const git = await tagFactory({user, name: 'git'});
  await db().update(tags).set({is_public: true}).where(eq(tags.id, git.id));
  const ls = await textEntryFactory({user, subject: 'list', body: 'ls -la'});
  const log = await textEntryFactory({user, subject: 'log', body: 'git log'});
  const untagged = await textEntryFactory({user, subject: 'alone'});
  await db()
    .update(textEntries)
    .set({is_public: true})
    .where(eq(textEntries.id, log.id));
  await tagTextEntryFactory({tag: shell, text_entry: log, user, order: 0});
  await tagTextEntryFactory({tag: shell, text_entry: ls, user, order: 1});
  await tagTextEntryFactory({tag: git, text_entry: log, user, order: 0});
  await textEntryReusedFactory({text_entry: ls, user});
  await textEntryReusedFactory({text_entry: ls, user});
  await textEntryReusedFactory({text_entry: untagged, user});
  return user;
}
