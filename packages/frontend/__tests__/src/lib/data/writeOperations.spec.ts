/**
 * Tag, entry, junction, reorder, and read-only writes against the mock API.
 */
import {CURSOR_START} from '@commandsnippets/api-shared/cursor';
import invariant from 'invariant';
import {HttpResponse, http} from 'msw/http';
import {describe, expect, it} from 'vitest';
import {apiClient} from '../../../../src/lib/api/apiClient';
import {entriesOfTag} from '../../../../src/lib/data/queries';
import {
  createEntry,
  createTag,
  deleteEntry,
  deleteTag,
  ReadOnlyError,
  renameTag,
  reorderEntries,
  reorderTags,
  reuseEntry,
  setEntryPublic,
  setTagPublic,
  tagEntry,
  untagEntry,
  updateEntry,
} from '../../../../src/lib/data/writes';
import {isLocalId} from '../../../../src/lib/sync/localIds';
import {syncSession} from '../../../../src/lib/sync/session';
import {
  API,
  dropNextPostResponse,
  offlineForWrites,
  server,
} from '../../../util/msw';
import {store, TEST_USER} from '../../../util/signIn';
import {
  db,
  entryRow,
  inTag,
  junctionRow,
  queued,
  sent,
  session,
  setupWriteTests,
  tagRow,
} from '../../../util/writesHarness';

setupWriteTests();

describe('the writes', () => {
  it('rename and delete tags; creating a name the user has is that tag', async () => {
    await session().sync.syncAll();

    await renameTag(session(), '2', 'renamed');
    await deleteTag(session(), '3');
    const named = await createTag(session(), 'renamed');
    expect(named.id).toBe('2');
    await session().sync.flush();

    expect((await tagRow('2'))?.attributes.name).toBe('renamed');
    expect((await tagRow('3'))?.attributes.is_deleted).toBe(true);
  });

  it('keep a tag asked for again by id, never making another of the name', async () => {
    await session().sync.syncAll();
    const before = await inTag('1');
    offlineForWrites();
    await createTag(session(), 'test-tag-1');
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();
    // Renamed on the API (another device) after it was asked for here.
    await apiClient.forVersion(1).updateTag('1', 'renamed-elsewhere');

    await session().sync.flush();

    // The rename is newer: it stands. No tag of the old name is made.
    expect(await inTag('1')).toEqual(before);
    expect((await tagRow('1'))?.attributes.name).toBe('renamed-elsewhere');
    const named = await db()
      .tags.where('owner')
      .equals(TEST_USER)
      .filter(tag => tag.attributes.name === 'test-tag-1')
      .count();
    expect(named).toBe(0);
    expect(await queued()).toBe(0);
  });

  it('send a create of a tag the user has, and a tagging of an entry tagged already', async () => {
    await session().sync.syncAll();
    const writes = sent();

    expect((await createTag(session(), 'test-tag-1')).id).toBe('1');
    await tagEntry(session(), '1', '1');
    await session().sync.flush();

    // Nothing changes, but the API records when each was asked for.
    expect(writes).toEqual([
      'PATCH /api/v1/tags/1',
      'POST /api/v1/tags_entries',
    ]);
  });

  it("show an entry made offline in a tag once, when its retried create brings another device's tagging of it", async () => {
    await session().sync.syncAll();
    dropNextPostResponse('/entries');
    const local = await createEntry(session(), 'retried', 'body', '2');
    await expect(session().sync.flush()).rejects.toThrow();
    const made = (await apiClient.getEntriesAfter(CURSOR_START)).data.find(
      entry => entry.attributes.client_id === local.id
    );
    invariant(made, 'the API should have made the entry');
    await apiClient.forVersion(1).tagEntry('2', made.id);
    // The retried create answers with the entry and that junction; this
    // device's own tagging then fails to be sent.
    server.use(http.post(`${API}/tags_entries`, () => HttpResponse.error()));

    await expect(session().sync.flush()).rejects.toThrow();
    expect((await inTag('2')).filter(id => id === made.id)).toHaveLength(1);
  });

  it('show a tagging whose answer was lost once, when a sync brings its junction', async () => {
    await session().sync.syncAll();
    // The API tags the entry, but its answer never arrives.
    dropNextPostResponse('/tags_entries');
    const local = await tagEntry(session(), '2', '3');
    await expect(session().sync.flush()).rejects.toThrow();

    await session().sync.syncAll();
    await session().sync.syncTag('2');
    const pair = async () =>
      (await db().junctions.where('owner').equals(TEST_USER).toArray()).filter(
        junction =>
          junction.relationships.tag.data.id === '2' &&
          junction.relationships.text_entry.data.id === '3'
      );
    // The API's junction, in place of the local one: shown once.
    expect(await inTag('2')).toEqual(['3']);
    const [junction] = await pair();
    expect(await pair()).toHaveLength(1);
    expect(junction?.localId).toBe(local.id);
    expect(isLocalId(junction?.id ?? 'local-')).toBe(false);
    // Still queued (the API records when it was made), now naming it.
    expect((await db().outbox.toArray()).map(row => row.write)).toEqual([
      expect.objectContaining({kind: 'tagEntry', junctionId: junction?.id}),
    ]);

    await session().sync.flush();
    expect(await queued()).toBe(0);
    expect(await pair()).toHaveLength(1);
    expect(await inTag('2')).toEqual(['3']);
  });

  it("show an entry made offline in a tag once, when a sync brings it and another device's tagging of it", async () => {
    await session().sync.syncAll();
    // The API makes the entry, but its answer never arrives.
    dropNextPostResponse('/entries');
    const local = await createEntry(session(), 'both', 'body', '2');
    await expect(session().sync.flush()).rejects.toThrow();
    // Another device puts the API's entry in the same tag.
    const listed = await apiClient.getEntriesAfter(CURSOR_START);
    const made = listed.data.find(
      entry => entry.attributes.client_id === local.id
    );
    invariant(made, 'the API should have made the entry');
    await apiClient.forVersion(1).tagEntry('2', made.id);

    await session().sync.syncAll();
    const pair = (
      await db().junctions.where('owner').equals(TEST_USER).toArray()
    ).filter(
      junction =>
        junction.relationships.tag.data.id === '2' &&
        junction.relationships.text_entry.data.id === made.id
    );
    expect(pair).toHaveLength(1);
    expect((await inTag('2')).filter(id => id === made.id)).toHaveLength(1);
    // The create is adopted; the tagging stays queued, naming the API's ids.
    expect((await db().outbox.toArray()).map(row => row.write)).toEqual([
      expect.objectContaining({
        kind: 'tagEntry',
        junctionId: pair[0]?.id,
        entryId: made.id,
      }),
    ]);
  });

  it('tag an entry at the bottom of a tag, and untag it', async () => {
    await session().sync.syncAll();

    const junction = await tagEntry(session(), '2', '1');
    expect(await inTag('2')).toContain('1');
    await session().sync.flush();
    expect(await inTag('2')).toContain('1');
    expect(await junctionRow(junction.id)).toBeUndefined();

    await untagEntry(session(), '2', '1');
    expect(await inTag('2')).not.toContain('1');
    await session().sync.flush();
    expect(await inTag('2')).not.toContain('1');
  });

  it('count a tagging and an untagging at once, as the API does', async () => {
    await session().sync.syncAll();
    const counts = async () => {
      const tag = await tagRow('2');
      const entry = await entryRow('1');
      invariant(tag && entry, 'tag 2 and entry 1 should be stored');
      return {
        tag: tag.attributes.entry_count,
        entry: entry.attributes.tag_count,
      };
    };
    const before = await counts();
    offlineForWrites();

    await tagEntry(session(), '2', '1');
    const tagged = {tag: before.tag + 1, entry: before.entry + 1};
    expect(await counts()).toEqual(tagged);
    // Tagged already: no count changes.
    await tagEntry(session(), '2', '1');
    expect(await counts()).toEqual(tagged);
    const made = await createEntry(session(), 'counted', 'body', '2');
    expect((await entryRow(made.id))?.attributes.tag_count).toBe(1);
    expect((await tagRow('2'))?.attributes.entry_count).toBe(before.tag + 2);
    await untagEntry(session(), '2', made.id);
    await untagEntry(session(), '2', '1');
    expect(await counts()).toEqual(before);

    // The API counts alike.
    server.resetHandlers();
    await session().sync.flush();
    expect(await counts()).toEqual(before);
  });

  it('keep the counts of a tagging not sent yet through a sync', async () => {
    await session().sync.syncAll();
    const tag = async () => {
      const row = await tagRow('2');
      invariant(row, 'tag 2 should be stored');
      return row.attributes;
    };
    const before = (await tag()).entry_count;
    // Another device renames the tag.
    await apiClient.forVersion(1).updateTag('2', 'renamed-elsewhere');
    offlineForWrites();
    await tagEntry(session(), '2', '1');

    // Reads still reach the API: the tag it reads is counted without the
    // tagging, and is left as it is until the tagging is sent.
    await session().sync.syncAll();
    expect((await tag()).entry_count).toBe(before + 1);

    // Its answer brings the tag as the API holds it then.
    server.resetHandlers();
    await session().sync.flush();
    expect(await tag()).toMatchObject({
      name: 'renamed-elsewhere',
      entry_count: before + 1,
    });
  });

  it('move a tag directly above another at once, and the API ranks it so', async () => {
    await session().sync.syncAll();
    const ranked = async () =>
      (await db().tags.where('owner').equals(TEST_USER).toArray())
        .filter(tag => !tag.attributes.is_deleted)
        .sort((a, b) => a.attributes.order - b.attributes.order)
        .map(tag => tag.id);
    const [first, second, third, fourth] = await ranked();

    await reorderTags(session(), fourth ?? '', second ?? '');
    const moved = [first, fourth, second, third];
    expect(await ranked()).toEqual(moved);
    await session().sync.flush();
    // At once, with the API's ranks (the tags shifted too), before a sync.
    expect(await ranked()).toEqual(moved);
    const orders = (await db().tags.toArray()).map(tag => tag.attributes.order);
    expect(new Set(orders).size).toBe(orders.length);
    await session().sync.syncAll();
    expect(await ranked()).toEqual(moved);
  });

  it('move an entry directly above another in a tag', async () => {
    await session().sync.syncAll();
    const ranked = async () =>
      (await entriesOfTag(session(), '1'))
        .sort(
          (a, b) => a.junction.attributes.order - b.junction.attributes.order
        )
        .map(({entry}) => entry.id);
    const [first, , third] = await ranked();

    await reorderEntries(session(), '1', third ?? '', first ?? '');
    const moved = await ranked();
    expect(moved.slice(0, 2)).toEqual([third, first]);
    await session().sync.flush();
    // At once, with the API's ranks, before a sync.
    expect(await ranked()).toEqual(moved);
    const orders = (await entriesOfTag(session(), '1')).map(
      ({junction}) => junction.attributes.order
    );
    expect(new Set(orders).size).toBe(orders.length);
    await session().sync.syncTag('1');
    expect(await ranked()).toEqual(moved);
  });

  it('store a moved tag as the API holds it once sent, though a sync left it as it was', async () => {
    await session().sync.syncAll();
    // Another device renames the tag, which this one moves meanwhile.
    await apiClient.forVersion(1).updateTag('3', 'renamed-elsewhere');
    offlineForWrites();
    await reorderTags(session(), '3', '1');
    await session().sync.syncAll();
    expect((await tagRow('3'))?.attributes.name).toBe('test-tag-3');

    server.resetHandlers();
    await session().sync.flush();
    // Read again, without another sync: the reorder answers nothing.
    const {data: held} = await apiClient.getTag('3');
    expect((await tagRow('3'))?.attributes).toEqual(held.attributes);
    expect(held.attributes.name).toBe('renamed-elsewhere');
  });

  it('store a moved junction as the API holds it once sent', async () => {
    await session().sync.syncAll();
    const [first, , third] = (await entriesOfTag(session(), '1'))
      .sort((a, b) => a.junction.attributes.order - b.junction.attributes.order)
      .map(({entry}) => entry.id);
    invariant(first && third, 'tag 1 should hold three entries');
    offlineForWrites();
    await reorderEntries(session(), '1', third, first);
    await session().sync.syncAll();

    server.resetHandlers();
    await session().sync.flush();
    const {
      data: [held],
    } = await apiClient.getJunction('1', third);
    invariant(held, 'the API should hold the junction');
    expect((await junctionRow(held.id))?.attributes).toEqual(held.attributes);
  });

  it("are refused unsent in another user's (read-only) data", async () => {
    const theirs = syncSession(TEST_USER, 'alice');
    const writes = sent();

    for (const write of [
      () => createTag(theirs, 'mine now'),
      // Refused as read-only before it is checked.
      () => createTag(theirs, '   '),
      () => renameTag(theirs, '70', 'renamed'),
      () => updateEntry(theirs, '71', '', 'body'),
      () => setTagPublic(theirs, '70', true),
      () => setEntryPublic(theirs, '71', true),
      () => deleteTag(theirs, '70'),
      () => reorderTags(theirs, '70', '73'),
      () => deleteEntry(theirs, '71'),
      () => reuseEntry(theirs, '71'),
      () => tagEntry(theirs, '70', '71'),
      () => untagEntry(theirs, '70', '71'),
      () => reorderEntries(theirs, '70', '71', '72'),
    ]) {
      await expect(write()).rejects.toBeInstanceOf(ReadOnlyError);
    }
    await theirs.sync.flush();

    expect(writes).toEqual([]);
    expect(await theirs.db.outbox.count()).toBe(0);
    expect(store.loggedInUser).toBe(TEST_USER);
  });

  it('send a reorder once, retrying only the read of its rows when that fails', async () => {
    await session().sync.syncAll();
    const firstOf = async () =>
      (await entriesOfTag(session(), '1')).sort(
        (a, b) => a.junction.attributes.order - b.junction.attributes.order
      )[0]?.entry.id;
    const lastOf = async () =>
      (await entriesOfTag(session(), '1')).sort(
        (a, b) => b.junction.attributes.order - a.junction.attributes.order
      )[0]?.entry.id;
    const [top, bottom] = [await lastOf(), await firstOf()];
    invariant(top && bottom, 'tag 1 should hold entries');
    offlineForWrites();
    await reorderTags(session(), '4', '2');
    await reorderEntries(session(), '1', top, bottom);
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();
    // The reorders reach the API; the reads of their rows fail, once each.
    server.use(
      http.get(`${API}/tags`, () => HttpResponse.error(), {once: true}),
      http.get(`${API}/tags_entries`, () => HttpResponse.error(), {
        once: true,
      })
    );
    const writes = sent();

    await expect(session().sync.flush()).rejects.toThrow();
    expect((await db().outbox.toArray()).map(row => row.write)).toEqual([
      {kind: 'refreshTags'},
      expect.objectContaining({kind: 'reorderEntries'}),
    ]);
    await expect(session().sync.flush()).rejects.toThrow();
    expect((await db().outbox.toArray()).map(row => row.write)).toEqual([
      {kind: 'refreshJunctions', tagId: '1'},
    ]);
    await session().sync.flush();

    // Each reorder sent once, its rows read again.
    expect(writes).toEqual([
      'POST /api/v1/tags/reorder',
      'POST /api/v1/tags_entries/reorder',
    ]);
    expect(await queued()).toBe(0);
    expect(await firstOf()).toBe(top);
  });
});
