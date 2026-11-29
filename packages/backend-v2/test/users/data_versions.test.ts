import {
  backupSchema,
  DATA_VERSION_HEADER,
  dataVersionDocumentSchema,
  dataVersionListDocumentSchema,
  restoreResultSchema,
} from '@commandsnippets/api-shared';
import {and, eq} from 'drizzle-orm';
import {beforeEach, describe, expect, it} from 'vitest';
import {isDataVersionChanged} from '../../src/db/errors';
import {
  dataVersions,
  entryReuses,
  tags,
  tagsEntries,
  textEntries,
  type User,
  users,
} from '../../src/db/schema';
import {now} from '../../src/lib/clock';
import {
  type ApiClient,
  type Base,
  clientFor,
  db,
  isoformat,
  json,
  makeStaff,
  refreshUser,
  reorderDocument,
  richUserFactory as richUser,
  setUpBase,
  taggingDocument,
} from '../helpers';
import {raceBeforeInsert, raceBeforeStatement} from '../support/races';

// v2: every user's data is in versions; their reads and writes are of the
// active one, and one that is not active never changes.

const VERSIONS = '/api/v1/user/data_versions';

/**
 * A client of `user`, whose writes name their active data version (as the
 * app's do once it has read it).
 */
async function clientOf(user: User, bindings?: Cloudflare.Env) {
  const client = await clientFor(user, bindings);
  client.dataVersion = (await refreshUser(user.id))?.active_version;
  return client;
}

async function backupOf(client: ApiClient) {
  return backupSchema.parse(
    await json(await client.get('/api/v1/user/backup'))
  );
}

/**
 * Restore `client`'s own backup: a new version of the same content, which
 * `client`'s writes then name (as the app's do once it holds it).
 */
async function restoreOwn(client: ApiClient): Promise<number> {
  const response = await client.post(
    '/api/v1/user/restore',
    await backupOf(client)
  );
  expect(response.status).toBe(200);
  const version = restoreResultSchema.parse(await json(response)).data_version;
  client.dataVersion = version;
  return version;
}

const listVersions = async (client: ApiClient) => {
  const response = await client.get(VERSIONS);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Content-Type')).toContain(
    'application/vnd.api+json'
  );
  return dataVersionListDocumentSchema.parse(await json(response)).data;
};

/** Make `version` active as `client`, whose writes then name it. */
async function activate(client: ApiClient, version: number | string) {
  const response = await client.post(`${VERSIONS}/${version}/activate`);
  if (response.status === 200) {
    client.dataVersion = Number(version);
  }
  return response;
}

const rowsOf = async (user: User, version: number) => {
  const of = <
    T extends
      | typeof tags
      | typeof textEntries
      | typeof tagsEntries
      | typeof entryReuses,
  >(
    table: T
  ) =>
    db()
      .select({id: table.id})
      .from(table)
      .where(and(eq(table.user_id, user.id), eq(table.version, version)));
  return {
    tags: (await of(tags)).length,
    entries: (await of(textEntries)).length,
    taggings: (await of(tagsEntries)).length,
    reuses: (await of(entryReuses)).length,
  };
};

/** `write` fails as the data version triggers refuse it. */
async function expectRefused(write: Promise<unknown>) {
  const error = await write.then(
    () => undefined,
    (reason: unknown) => reason
  );
  expect(isDataVersionChanged(error)).toBe(true);
}

const createEntry = (client: ApiClient, headers: Record<string, string> = {}) =>
  client.request(
    'POST',
    '/api/v1/entries',
    {data: {type: 'TextEntry', attributes: {subject: 'made', body: 'body'}}},
    headers
  );

let base: Base;
let client: ApiClient;

beforeEach(async () => {
  base = await setUpBase();
  client = base.user1Client;
});

describe('GET /api/v1/user/data_versions', () => {
  it("lists a new account's first version, active", async () => {
    const [version] = await listVersions(client);
    expect(version).toEqual({
      type: 'DataVersion',
      id: '1',
      attributes: {
        version: 1,
        date_created: isoformat(base.user1.date_joined),
        active: true,
        origin: 'initial',
        backup_username: null,
        backup_exported: null,
        tag_count: 2,
        entry_count: 2,
      },
    });
  });

  it('lists every version, newest first, with what each holds', async () => {
    const source = await richUser();
    const backup = await backupOf(await clientOf(source));
    await client.post('/api/v1/user/restore', backup);

    const versions = await listVersions(client);

    expect(versions.map(({attributes}) => attributes)).toEqual([
      {
        version: 2,
        date_created: expect.any(String),
        active: true,
        origin: 'restore',
        backup_username: source.username,
        backup_exported: backup.date_exported,
        tag_count: 2,
        entry_count: 3,
      },
      expect.objectContaining({version: 1, active: false, origin: 'initial'}),
    ]);
  });

  it('is refused without a session', async () => {
    expect((await base.unauthenticatedClient.get(VERSIONS)).status).toBe(403);
  });
});

describe('POST /api/v1/user/data_versions/:version/activate', () => {
  it('makes a version active again, its data what the user reads', async () => {
    const before = await backupOf(client);
    await restoreOwn(client);
    const revision = (await refreshUser(base.user1.id))?.public_revision ?? 0;

    const response = await activate(client, 1);

    expect(response.status).toBe(200);
    const {data} = dataVersionDocumentSchema.parse(await json(response));
    expect(data.attributes).toMatchObject({version: 1, active: true});
    expect((await refreshUser(base.user1.id))?.active_version).toBe(1);
    const user = await json(await client.get('/api/v1/user'));
    expect(user.data.attributes.data_version).toBe(1);
    expect({...(await backupOf(client)), date_exported: ''}).toEqual({
      ...before,
      date_exported: '',
    });
    // The public view moves with it.
    expect(
      (await refreshUser(base.user1.id))?.public_revision ?? 0
    ).toBeGreaterThan(revision);
  });

  it('changes nothing for the version already active', async () => {
    const revision = (await refreshUser(base.user1.id))?.public_revision;
    expect((await activate(client, 1)).status).toBe(200);
    expect((await refreshUser(base.user1.id))?.public_revision).toBe(revision);
  });

  it('answers a version the user does not have with a 404', async () => {
    for (const version of ['2', '0', 'one']) {
      const response = await activate(client, version);
      expect(response.status).toBe(404);
    }
    // Another user's version 2 is not theirs.
    await restoreOwn(await clientOf(base.user2));
    expect((await activate(client, 2)).status).toBe(404);
  });
});

describe('DELETE /api/v1/user/data_versions/:version', () => {
  it('deletes a version that is not active, rows and all', async () => {
    const user = await richUser();
    const own = await clientOf(user);
    await restoreOwn(own);
    expect(await rowsOf(user, 1)).toEqual({
      tags: 2,
      entries: 3,
      taggings: 3,
      reuses: 3,
    });

    const response = await own.delete(`${VERSIONS}/1`);

    expect(response.status).toBe(204);
    expect(await rowsOf(user, 1)).toEqual({
      tags: 0,
      entries: 0,
      taggings: 0,
      reuses: 0,
    });
    expect((await listVersions(own)).map(({id}) => id)).toEqual(['2']);
    // The active version is as it was.
    expect(await rowsOf(user, 2)).toEqual({
      tags: 2,
      entries: 3,
      taggings: 3,
      reuses: 3,
    });
  });

  it('never deletes the active version', async () => {
    const response = await client.delete(`${VERSIONS}/1`);
    expect(response.status).toBe(400);
    expect((await listVersions(client)).map(({id}) => id)).toEqual(['1']);
  });

  it('answers a version the user does not have with a 404', async () => {
    expect((await client.delete(`${VERSIONS}/7`)).status).toBe(404);
  });

  it('never gives a deleted version number out again', async () => {
    await restoreOwn(client);
    await restoreOwn(client);
    await activate(client, 1);
    expect((await client.delete(`${VERSIONS}/3`)).status).toBe(204);
    expect(await restoreOwn(client)).toBe(4);
  });
});

describe('the version a request names', () => {
  it('must be the active one: another is a 409, for reads and writes', async () => {
    await restoreOwn(client);
    const stale = {[DATA_VERSION_HEADER]: '1'};
    for (const response of [
      await client.get('/api/v1/tags', stale),
      await client.get(
        '/api/v1/entries?page[after]=1970-01-01T00:00:00.000000,0',
        stale
      ),
      await createEntry(client, stale),
    ]) {
      expect(response.status).toBe(409);
      expect((await json(response)).errors[0].code).toBe(
        'data_version_changed'
      );
    }
    expect(
      (await client.get('/api/v1/tags', {[DATA_VERSION_HEADER]: '2'})).status
    ).toBe(200);
    expect((await client.get('/api/v1/tags')).status).toBe(200);
  });

  it('must be named by a write: one naming none is refused, changing nothing', async () => {
    const [entry] = (await json(await client.get('/api/v1/entries'))).data;
    const [top, bottom] = (await json(await client.get('/api/v1/tags'))).data;
    const backup = await backupOf(client);
    const before = await rowsOf(base.user1, 1);
    client.dataVersion = undefined;
    for (const response of [
      await createEntry(client),
      await client.patch(`/api/v1/entries/${entry.id}`, {
        data: {type: 'TextEntry', id: entry.id, attributes: {subject: 'x'}},
      }),
      await client.delete(`/api/v1/entries/${entry.id}`),
      await client.post('/api/v1/tags', {
        data: {type: 'Tag', attributes: {name: 'unnamed'}},
      }),
      await client.post(
        '/api/v1/tags/reorder',
        reorderDocument('Tag', top.id, bottom.id)
      ),
      await client.post('/api/v1/user/restore', backup),
    ]) {
      expect(response.status).toBe(400);
      expect((await json(response)).errors[0].detail).toMatch(
        DATA_VERSION_HEADER
      );
    }
    expect(await rowsOf(base.user1, 1)).toEqual(before);
    expect((await listVersions(client)).map(({id}) => id)).toEqual(['1']);
    // A read naming none is of the active one.
    expect((await client.get('/api/v1/tags')).status).toBe(200);
  });

  it('must be a version number', async () => {
    const response = await client.get('/api/v1/tags', {
      [DATA_VERSION_HEADER]: 'latest',
    });
    expect(response.status).toBe(400);
  });

  it('decides what is read: only the rows of the active version', async () => {
    const before = await json(await client.get('/api/v1/entries'));
    await restoreOwn(client);
    const after = await json(await client.get('/api/v1/entries'));
    const ids = (body: {data: {id: string}[]}) => body.data.map(({id}) => id);
    expect(ids(after)).toHaveLength(ids(before).length);
    expect(ids(after).some(id => ids(before).includes(id))).toBe(false);
  });
});

describe('a client id', () => {
  const createTag = (name: string) =>
    client.post('/api/v1/tags', {
      data: {type: 'Tag', attributes: {name, client_id: 'local-1'}},
    });
  const tagOf = async (response: Response) => {
    expect(response.status).toBe(201);
    const {data} = await json(response);
    const [row] = await db()
      .select()
      .from(tags)
      .where(eq(tags.id, Number(data.id)));
    return {id: data.id, name: row?.name, version: row?.version};
  };

  it("names one tag in each version: a create naming it makes that version's once", async () => {
    const first = await tagOf(await createTag('first'));
    await restoreOwn(client);

    const made = await tagOf(await createTag('again'));
    expect(made).toEqual({id: made.id, name: 'again', version: 2});
    expect(made.id).not.toBe(first.id);
    // Retried, whatever it is called: the tag it made.
    expect(await tagOf(await createTag('renamed'))).toEqual(made);
    // And in the first version, the tag it made there.
    await activate(client, 1);
    expect(await tagOf(await createTag('other'))).toEqual(first);
  });
});

describe('a version that is not active', () => {
  it("is no row to the API's writes", async () => {
    const [entry] = (await json(await client.get('/api/v1/entries'))).data;
    const [tag] = (await json(await client.get('/api/v1/tags'))).data;
    await restoreOwn(client);

    const edit = await client.patch(`/api/v1/entries/${entry.id}`, {
      data: {type: 'TextEntry', id: entry.id, attributes: {subject: 'stale'}},
    });
    expect(edit.status).toBe(404);
    const tagging = await client.post(
      '/api/v1/tags_entries',
      taggingDocument(tag.id, entry.id)
    );
    expect(tagging.status).toBe(400);
    const [row] = await db()
      .select()
      .from(textEntries)
      .where(eq(textEntries.id, Number(entry.id)));
    expect(row?.subject).not.toBe('stale');
  });

  it('never changes, in the database', async () => {
    const [entry] = await db()
      .select()
      .from(textEntries)
      .where(eq(textEntries.user_id, base.user1.id));
    if (entry === undefined) throw new Error('the user has entries');
    await restoreOwn(client);

    await expectRefused(
      db()
        .update(textEntries)
        .set({subject: 'stale'})
        .where(eq(textEntries.id, entry.id))
    );
    await expectRefused(
      db().delete(textEntries).where(eq(textEntries.id, entry.id))
    );
    await expectRefused(
      db().insert(textEntries).values({
        subject: 'stale',
        body: 'body',
        user_id: base.user1.id,
        version: 1,
        date_created: now(),
        date_updated: now(),
      })
    );
    // Nor moves to another version.
    await activate(client, 1);
    await expectRefused(
      db()
        .update(textEntries)
        .set({version: 2})
        .where(eq(textEntries.id, entry.id))
    );
  });

  it('nor takes a tagging of rows of another version', async () => {
    const [entry] = await db()
      .select()
      .from(textEntries)
      .where(eq(textEntries.user_id, base.user1.id));
    await restoreOwn(client);
    const [tag] = await db()
      .select()
      .from(tags)
      .where(and(eq(tags.user_id, base.user1.id), eq(tags.version, 2)));
    await expectRefused(
      db()
        .insert(tagsEntries)
        .values({
          tag_id: tag?.id ?? 0,
          text_entry_id: entry?.id ?? 0,
          user_id: base.user1.id,
          version: 2,
          order: 9,
          date_created: now(),
          date_updated: now(),
        })
    );
  });
});

describe('a switch that lands while a write is on its way', () => {
  it('refuses a create in its own statement', async () => {
    await restoreOwn(client);
    // Version 1 becomes active after the create is checked, before it
    // inserts.
    const raced = await clientOf(
      base.user1,
      raceBeforeInsert('text_entries_textentry', () => activate(client, 1))
    );

    const response = await createEntry(raced, {[DATA_VERSION_HEADER]: '2'});

    expect(response.status).toBe(409);
    expect((await json(response)).errors[0].code).toBe('data_version_changed');
    expect((await refreshUser(base.user1.id))?.active_version).toBe(1);
    expect((await rowsOf(base.user1, 2)).entries).toBe(2);
  });

  it('refuses a reorder in its move', async () => {
    await restoreOwn(client);
    const [top, bottom] = (await json(await client.get('/api/v1/tags'))).data;
    const raced = await clientOf(
      base.user1,
      raceBeforeStatement(/^\s*update "tags_tag"\s+set "order"/i, () =>
        activate(client, 1)
      )
    );

    const response = await raced.post(
      '/api/v1/tags/reorder',
      reorderDocument('Tag', bottom.id, top.id)
    );

    expect(response.status).toBe(409);
    // The switch ran in the race (the reorder named version 2, active then).
    expect((await refreshUser(base.user1.id))?.active_version).toBe(1);
  });

  it('refuses a delete in its update', async () => {
    await restoreOwn(client);
    const [tag] = (await json(await client.get('/api/v1/tags'))).data;
    const raced = await clientOf(
      base.user1,
      raceBeforeStatement(/^\s*update "tags_tag" set/i, () =>
        activate(client, 1)
      )
    );

    const response = await raced.delete(`/api/v1/tags/${tag.id}`);

    expect(response.status).toBe(409);
    expect((await refreshUser(base.user1.id))?.active_version).toBe(1);
    const [row] = await db()
      .select()
      .from(tags)
      .where(eq(tags.id, Number(tag.id)));
    expect(row?.is_deleted).toBe(false);
  });
});

describe('a delete and a switch at once', () => {
  it('answers a switch to a version deleted meanwhile with a 404', async () => {
    await restoreOwn(client);
    await activate(client, 1);
    const raced = await clientOf(
      base.user1,
      raceBeforeStatement(
        /^\s*update "users_user" set .*"active_version"/is,
        () => client.delete(`${VERSIONS}/2`)
      )
    );

    expect((await activate(raced, 2)).status).toBe(404);
    expect((await refreshUser(base.user1.id))?.active_version).toBe(1);
  });

  it('deletes nothing of a version made active meanwhile', async () => {
    await restoreOwn(client);
    const raced = await clientOf(
      base.user1,
      raceBeforeStatement(/^\s*delete from "users_dataversion"/i, () =>
        activate(client, 1)
      )
    );

    expect((await raced.delete(`${VERSIONS}/1`)).status).toBe(400);
    expect((await rowsOf(base.user1, 1)).entries).toBe(2);
    expect((await listVersions(client)).map(({id}) => id)).toEqual(['2', '1']);
  });

  it('answers a delete of a version deleted meanwhile with a 404', async () => {
    await restoreOwn(client);
    const raced = await clientOf(
      base.user1,
      raceBeforeStatement(/^\s*delete from "users_dataversion"/i, () =>
        client.delete(`${VERSIONS}/1`)
      )
    );

    const response = await raced.delete(`${VERSIONS}/1`);
    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({
      errors: [
        {
          detail: 'No DataVersion matches the given query.',
          status: '404',
          source: {pointer: '/data'},
          code: 'not_found',
        },
      ],
    });
    expect((await rowsOf(base.user1, 1)).entries).toBe(0);
    expect((await listVersions(client)).map(({id}) => id)).toEqual(['2']);
  });
});

describe('two restores over one version at once', () => {
  it('make one version: the one committed last is refused', async () => {
    const backup = await backupOf(client);
    let first = 0;
    const raced = await clientOf(
      base.user1,
      raceBeforeStatement(/insert into "users_dataversion"/i, async () => {
        first = await restoreOwn(client);
      })
    );

    const response = await raced.post('/api/v1/user/restore', backup);

    expect(first).toBe(2);
    expect(response.status).toBe(409);
    expect((await json(response)).errors[0].code).toBe('data_version_changed');
    expect((await refreshUser(base.user1.id))?.active_version).toBe(2);
    expect((await listVersions(client)).map(({id}) => id)).toEqual(['2', '1']);
  });
});

describe("another user's data", () => {
  it('is read at their active version by staff, and by the public', async () => {
    const owner = await richUser();
    const own = await clientOf(owner);
    await restoreOwn(own);
    await makeStaff(base.user1);
    const staff = await clientOf(base.user1);

    const read = await json(
      await staff.get(`/api/v1/admin/users/${owner.id}/entries`)
    );
    const versioned = await db()
      .select({id: textEntries.id})
      .from(textEntries)
      .where(
        and(eq(textEntries.user_id, owner.id), eq(textEntries.version, 2))
      );
    expect(read.data.map(({id}: {id: string}) => Number(id)).sort()).toEqual(
      versioned.map(({id}) => id).sort()
    );
    const stale = await staff.get(`/api/v1/admin/users/${owner.id}/entries`, {
      [DATA_VERSION_HEADER]: '1',
    });
    expect(stale.status).toBe(409);
    const admin = await json(
      await staff.get(`/api/v1/admin/users/${owner.id}`)
    );
    expect(admin.data.attributes).toMatchObject({
      data_version: 2,
      entry_count: 3,
      tag_count: 2,
    });

    const publicTags = await json(
      await base.unauthenticatedClient.get(
        `/api/v1/users/${owner.username}/tags`
      )
    );
    const versionedTags = await db()
      .select({id: tags.id})
      .from(tags)
      .where(
        and(
          eq(tags.user_id, owner.id),
          eq(tags.version, 2),
          eq(tags.is_public, true)
        )
      );
    expect(publicTags.data.map(({id}: {id: string}) => Number(id))).toEqual(
      versionedTags.map(({id}) => id)
    );
  });
});

describe('a backup of a version', () => {
  it('is of the one `?version=` names, or the active one', async () => {
    const before = await backupOf(client);
    await restoreOwn(client);

    const old = await json(await client.get('/api/v1/user/backup?version=1'));
    expect(old.entries.map(({id}: {id: string}) => id)).toEqual(
      before.entries.map(({id}) => id)
    );
    for (const version of ['7', 'x']) {
      expect(
        (await client.get(`/api/v1/user/backup?version=${version}`)).status
      ).toBe(404);
    }
  });
});

describe('an account with versions', () => {
  it('is deleted with all of them', async () => {
    const owner = await richUser();
    await restoreOwn(await clientOf(owner));
    await db().delete(users).where(eq(users.id, owner.id));
    expect(await rowsOf(owner, 1)).toEqual({
      tags: 0,
      entries: 0,
      taggings: 0,
      reuses: 0,
    });
    expect(await rowsOf(owner, 2)).toEqual({
      tags: 0,
      entries: 0,
      taggings: 0,
      reuses: 0,
    });
    const left = await db()
      .select()
      .from(dataVersions)
      .where(eq(dataVersions.user_id, owner.id));
    expect(left).toEqual([]);
  });
});
