/**
 * The writes (src/lib/data/writes.ts), local first, and their queue
 * (src/lib/sync/outbox.ts) against the mock API, which keeps state as the
 * API's database would: each write is stored at once and queued, and a flush
 * sends the queue in order, storing what the API answered.
 */

import {formatMicros} from '@commandsnippets/api-shared/datetime';
import {
  CLIENT_UPDATED_HEADER,
  CLIENT_WRITE_ID_HEADER,
  CODES,
  EXPECTED_USER_HEADER,
} from '@commandsnippets/api-shared/messages';
import {act} from '@testing-library/react';
import invariant from 'invariant';
import {HttpResponse, http} from 'msw/http';
import {delay} from 'msw/utils/delay';
import {describe, expect, it, vi} from 'vitest';
import {apiClient} from '../../../../src/lib/api/apiClient';
import {setSignedInUser} from '../../../../src/lib/auth/authUtils';
import {entriesOfTag} from '../../../../src/lib/data/queries';
import {
  createEntry,
  createTag,
  deleteEntry,
  deleteTag,
  InvalidWriteError,
  renameTag,
  reuseEntry,
  setEntryPublic,
  setTagPublic,
  untagEntry,
  updateEntry,
} from '../../../../src/lib/data/writes';
import {isLocalId} from '../../../../src/lib/sync/localIds';
import {LAST_MADE_KEY} from '../../../../src/lib/sync/made';
import {errorDocument} from '../../../../src/msw/documents';
import {apiClientMethods} from '../../../util/apiClientMethods';
import {API, offlineForWrites, recordRequests, server} from '../../../util/msw';
import {store, TEST_USER} from '../../../util/signIn';
import {
  db,
  entryRow,
  inTag,
  queued,
  sent,
  session,
  setupWriteTests,
  tagRow,
} from '../../../util/writesHarness';

setupWriteTests();

describe('a write', () => {
  it('is stored and queued at once, before the API answers', async () => {
    server.use(
      http.post(`${API}/tags`, async () => {
        await delay('infinite');
      })
    );

    const tag = await createTag(session(), ' new-tag ');

    expect(isLocalId(tag.id)).toBe(true);
    expect((await tagRow(tag.id))?.attributes.name).toBe('new-tag');
    expect(await queued()).toBe(1);
  });

  it('reaches the API in order, and the rows get the API ids', async () => {
    await session().sync.syncAll();
    const writes = sent();

    const tag = await createTag(session(), 'mine');
    const entry = await createEntry(session(), 'subject', 'body', tag.id);
    await session().sync.flush();

    expect(writes).toEqual([
      'POST /api/v1/tags',
      'POST /api/v1/entries',
      'POST /api/v1/tags_entries',
    ]);
    expect(await queued()).toBe(0);
    // The local rows are gone; the API's hold the same data, linked.
    expect(await tagRow(tag.id)).toBeUndefined();
    expect(await entryRow(entry.id)).toBeUndefined();
    const stored = await db()
      .tags.where('owner')
      .equals(TEST_USER)
      .filter(row => row.attributes.name === 'mine')
      .first();
    expect(isLocalId(stored?.id ?? 'local-')).toBe(false);
    const listed = await entriesOfTag(session(), stored?.id ?? '');
    expect(listed.map(({entry: row}) => row.attributes.subject)).toEqual([
      'subject',
    ]);
    expect(isLocalId(listed[0]?.entry.id ?? 'local-')).toBe(false);
    expect(isLocalId(listed[0]?.junction.id ?? 'local-')).toBe(false);
  });

  it('follows its row to the API id in the selection', async () => {
    const tag = await createTag(session(), 'selected');
    act(() => store.setTagSelectedID(tag.id));

    await session().sync.flush();

    expect(isLocalId(store.tagSelectedID)).toBe(false);
    expect((await tagRow(store.tagSelectedID))?.attributes.name).toBe(
      'selected'
    );
  });

  it('names when it was made, the signed-in user, and itself on every attempt', async () => {
    await session().sync.syncAll();
    const headers = recordRequests(request =>
      request.method === 'GET'
        ? undefined
        : [
            request.headers.get(CLIENT_UPDATED_HEADER),
            request.headers.get(EXPECTED_USER_HEADER),
            request.headers.get(CLIENT_WRITE_ID_HEADER),
          ]
    );
    offlineForWrites();
    await renameTag(session(), '2', 'renamed');
    await renameTag(session(), '3', 'renamed-too');
    const [first, second] = await db().outbox.toArray();
    invariant(first && second, 'both writes should be queued');
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();

    await session().sync.flush();

    // When it was made (not when it was sent), by whom, and which write:
    // the same id on the failed attempt and the retry, another's apart.
    const attempts = headers.filter(([, , id]) => id === first.writeId);
    expect(attempts.length).toBeGreaterThan(1);
    for (const attempt of attempts) {
      expect(attempt).toEqual([first.made, TEST_USER, first.writeId]);
    }
    expect(headers.at(-1)).toEqual([second.made, TEST_USER, second.writeId]);
    expect(
      headers.every(([, , id]) => id === first.writeId || id === second.writeId)
    ).toBe(true);
    expect(first.writeId).not.toBe(second.writeId);
    expect(first.made).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}$/);
    expect(await queued()).toBe(0);
  });

  it('is made after every write made before it here, though the clock is set back', async () => {
    await session().sync.syncAll();
    offlineForWrites();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    await renameTag(session(), '2', 'first');
    // The clock is set back a minute.
    clock.mockReturnValue(now);
    await renameTag(session(), '2', 'second');
    // Another tab (or this page before a reload) made one later still.
    const later = formatMicros((now + 120_000) * 1000);
    localStorage.setItem(LAST_MADE_KEY, String((now + 120_000) * 1000));
    await renameTag(session(), '2', 'third');

    const [first, second, third] = (await db().outbox.toArray()).map(
      row => row.made
    );
    invariant(first && second && third, 'the three writes should be queued');
    expect(second > first).toBe(true);
    expect(third > later).toBe(true);
    localStorage.removeItem(LAST_MADE_KEY);
  });

  it('is made after every write queued before it, by any tab at once', async () => {
    await session().sync.syncAll();
    offlineForWrites();
    // Two tabs read the same clock, and neither sees the other's last time
    // in the browser's storage yet.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
    vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);
    vi.resetModules();
    const otherTab = await import('../../../../src/lib/sync/made');
    const otherQueue = await import('../../../../src/lib/sync/outbox');
    await db().transaction('rw', [db().outbox, db().cursors], async () => {
      const made = await otherTab.nextMade(db(), TEST_USER);
      await otherQueue.enqueue(
        db(),
        TEST_USER,
        {kind: 'deleteTag', tagId: '3'},
        made
      );
    });

    await renameTag(session(), '2', 'here');
    const [theirs, ours] = (await db().outbox.toArray()).map(row => row.made);
    invariant(theirs && ours, 'both writes should be queued');
    expect(ours > theirs).toBe(true);
  });

  it('sends its local id with a create, so a retry makes the entry once', async () => {
    const create = vi.spyOn(apiClientMethods, 'createEntry');

    const entry = await createEntry(session(), 'once', 'body');
    await session().sync.flush();

    expect(create).toHaveBeenCalledWith(
      {subject: 'once', body: 'body', kind: 'snippet'},
      entry.id,
      expect.any(String)
    );
  });

  it("stores and sends an entry's kind, and an edit keeps it unless it names one", async () => {
    await session().sync.syncAll();
    const create = vi.spyOn(apiClientMethods, 'createEntry');
    const update = vi.spyOn(apiClientMethods, 'updateEntry');

    const entry = await createEntry(
      session(),
      'split',
      'cmd + d',
      undefined,
      'shortcut'
    );
    expect((await entryRow(entry.id))?.attributes.kind).toBe('shortcut');
    await session().sync.flush();
    const [sent] = create.mock.calls[0] ?? [];
    expect(sent).toEqual({subject: 'split', body: 'cmd + d', kind: 'shortcut'});

    // Edits from an editor that still holds the local id.
    const kept = await updateEntry(
      session(),
      entry.id,
      'split right',
      'cmd + d'
    );
    expect(kept?.attributes.kind).toBe('shortcut');
    const changed = await updateEntry(
      session(),
      entry.id,
      'split right',
      'cmd + d',
      'snippet'
    );
    expect(changed?.attributes.kind).toBe('snippet');
    await session().sync.flush();

    expect(update.mock.calls.map(([, fields]) => fields)).toEqual([
      {subject: 'split right', body: 'cmd + d'},
      {subject: 'split right', body: 'cmd + d', kind: 'snippet'},
    ]);
  });

  it('to a row there is none of changes and queues nothing', async () => {
    await session().sync.syncAll();
    const writes = sent();

    expect(await updateEntry(session(), 'none', 'subject', 'body')).toBeNull();
    await setEntryPublic(session(), 'none', true);
    await deleteEntry(session(), 'none');
    await reuseEntry(session(), 'none');
    await setTagPublic(session(), 'none', true);
    await deleteTag(session(), 'none');
    await session().sync.flush();

    expect(await entryRow('none')).toBeUndefined();
    expect(await tagRow('none')).toBeUndefined();
    expect(await queued()).toBe(0);
    expect(writes).toEqual([]);
  });
});

describe('a remap', () => {
  it('reaches the other tabs, and theirs this one', async () => {
    const otherTab = new BroadcastChannel('commandsnippets-remaps');
    const heard: unknown[] = [];
    otherTab.onmessage = ({data}) => heard.push(data);

    const tag = await createTag(session(), 'shared');
    await session().sync.flush();
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0]).toMatchObject({
      owner: TEST_USER,
      type: 'Tag',
      from: tag.id,
    });

    // Another tab's remap moves this tab's selection.
    act(() => store.setTagSelectedID('local-elsewhere'));
    otherTab.postMessage({
      owner: TEST_USER,
      type: 'Tag',
      from: 'local-elsewhere',
      to: '42',
    });
    await vi.waitFor(() => expect(store.tagSelectedID).toBe('42'));
    otherTab.close();
  });
});

describe('a write naming a local id', () => {
  it("reaches the row once the API's id has replaced it (an editor opened before)", async () => {
    const entry = await createEntry(session(), 'first', 'body');
    await session().sync.flush();
    expect(await entryRow(entry.id)).toBeUndefined();
    const writes = sent();

    // Saved from an editor that still holds the local id.
    const edited = await updateEntry(session(), entry.id, 'second', 'body');
    await session().sync.flush();

    expect(edited?.attributes.subject).toBe('second');
    expect(isLocalId(edited?.id ?? 'local-')).toBe(false);
    expect(writes).toEqual([`PATCH /api/v1/entries/${edited?.id}`]);
  });

  it("names the queue's owner, whoever this tab is signed in as when it is sent", async () => {
    const named = recordRequests(({method, headers}) =>
      method === 'GET' ? undefined : headers.get(EXPECTED_USER_HEADER)
    );
    offlineForWrites();
    await createTag(session(), 'mine');
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();

    // The tab reads another sign-in by the time the write is sent.
    setSignedInUser(() => 'someone-else');
    try {
      await session().sync.flush();
    } finally {
      setSignedInUser(() => store.loggedInUser);
    }

    expect(named.at(-1)).toBe(TEST_USER);
  });
});

describe('offline', () => {
  it('keeps every write, and sends them all once back online', async () => {
    await session().sync.syncAll();
    offlineForWrites();

    const tag = await createTag(session(), 'offline');
    await renameTag(session(), '2', 'renamed offline');
    await deleteEntry(session(), '4');
    await untagEntry(session(), '1', '2');
    await expect(session().sync.flush()).rejects.toThrow();

    // All of it shows, and all of it waits.
    expect((await tagRow(tag.id))?.attributes.name).toBe('offline');
    expect((await tagRow('2'))?.attributes.name).toBe('renamed offline');
    expect((await entryRow('4'))?.attributes.is_deleted).toBe(true);
    expect(await inTag('1')).toEqual(['1', '3']);
    expect(await queued()).toBe(4);

    server.resetHandlers();
    await session().sync.flush();
    expect(await queued()).toBe(0);
    await session().sync.syncAll();
    expect((await tagRow('2'))?.attributes.name).toBe('renamed offline');
    expect((await entryRow('4'))?.attributes.is_deleted).toBe(true);
    expect(await inTag('1')).toEqual(['1', '3']);
  });

  it('is never undone by a sync before the write is sent', async () => {
    await session().sync.syncAll();
    offlineForWrites();
    await renameTag(session(), '2', 'mine');
    await untagEntry(session(), '1', '3');

    // The sync reads the API's (older) copies of both.
    await db().cursors.clear();
    await session().sync.syncAll();

    expect((await tagRow('2'))?.attributes.name).toBe('mine');
    expect(await inTag('1')).not.toContain('3');
  });
});

describe('a write the API fails', () => {
  it('stays queued, in order, after a 5xx, and goes on the next flush', async () => {
    await session().sync.syncAll();
    server.use(
      http.patch(`${API}/tags/:id`, () =>
        HttpResponse.json({errors: []}, {status: 503})
      )
    );
    await renameTag(session(), '2', 'later');
    await deleteTag(session(), '3');
    await expect(session().sync.flush()).rejects.toThrow('Service Unavailable');
    expect(await queued()).toBe(2);

    server.resetHandlers();
    await session().sync.flush();
    expect(await queued()).toBe(0);
    expect((await tagRow('2'))?.attributes.name).toBe('later');
    expect((await tagRow('3'))?.attributes.is_deleted).toBe(true);
  });
});

describe('a write a newer one beat (last writer wins)', () => {
  it('keeps the row as the API answers it', async () => {
    await session().sync.syncAll();
    // Another device renamed it later than this write was made: the API
    // changes nothing, and answers with the tag as it stands.
    server.use(
      http.patch(`${API}/tags/:id`, async () => {
        const {data} = await apiClient.getTag('2');
        return HttpResponse.json({
          data: {...data, attributes: {...data.attributes, name: 'newer'}},
        });
      })
    );

    await renameTag(session(), '2', 'older');
    await session().sync.flush();

    expect((await tagRow('2'))?.attributes.name).toBe('newer');
  });

  it('a create of a tag another device made is that tag', async () => {
    await session().sync.syncAll();
    offlineForWrites();
    // Made here offline...
    const local = await createTag(session(), 'elsewhere');
    const entry = await createEntry(session(), 'in it', 'body', local.id);
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();
    // ...and on the API by another device, which a sync brings meanwhile.
    const {data: theirs} = await apiClient.forVersion(1).createTag('elsewhere');
    await session().sync.syncAll();
    const named = async () =>
      (await db().tags.where('owner').equals(TEST_USER).toArray()).filter(
        tag => tag.attributes.name === 'elsewhere'
      );
    expect(await named()).toHaveLength(2);

    await session().sync.flush();

    // One tag of the name, the API's, with the entry in it.
    expect((await named()).map(tag => tag.id)).toEqual([theirs.id]);
    const stored = await db()
      .entries.where('owner')
      .equals(TEST_USER)
      .filter(row => row.attributes.subject === 'in it')
      .first();
    expect(isLocalId(entry.id)).toBe(true);
    expect(await inTag(theirs.id)).toEqual([stored?.id]);
  });
});

describe('a write the API would refuse', () => {
  it('is never made: nothing stored or queued, and the editor keeps it', async () => {
    await session().sync.syncAll();
    const writes = sent();
    const entries = await db().entries.count();

    await expect(
      createEntry(session(), 'subject', 'x'.repeat(1025))
    ).rejects.toBeInstanceOf(InvalidWriteError);
    await expect(
      updateEntry(session(), '1', '', 'body')
    ).rejects.toBeInstanceOf(InvalidWriteError);
    await expect(createTag(session(), '   ')).rejects.toBeInstanceOf(
      InvalidWriteError
    );
    // A user's tags have unique names, deleted ones' included.
    await deleteTag(session(), '3');
    await expect(
      renameTag(session(), '2', 'test-tag-3')
    ).rejects.toBeInstanceOf(InvalidWriteError);
    await session().sync.flush();

    expect(await db().entries.count()).toBe(entries);
    expect((await entryRow('1'))?.attributes.subject).not.toBe('');
    expect((await tagRow('2'))?.attributes.name).toBe('test-tag-2');
    expect(writes).toEqual(['DELETE /api/v1/tags/3']);
  });
});

describe('a write the API refuses', () => {
  it('is dropped, and its row put back as the API holds it', async () => {
    await session().sync.syncAll();
    const name = (await tagRow('2'))?.attributes.name;
    server.use(
      http.patch(`${API}/tags/:id`, () =>
        HttpResponse.json(
          errorDocument(
            400,
            CODES.unique,
            'The fields name, user must make a unique set.'
          ),
          {status: 400}
        )
      )
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await renameTag(session(), '2', 'taken');
    expect((await tagRow('2'))?.attributes.name).toBe('taken');
    await session().sync.flush();

    expect(await queued()).toBe(0);
    expect((await tagRow('2'))?.attributes.name).toBe(name);
  });

  it('has its row put back once the API can be reached', async () => {
    await session().sync.syncAll();
    server.use(
      http.patch(`${API}/tags/:id`, () =>
        HttpResponse.json(errorDocument(400, CODES.invalid, 'No.'), {
          status: 400,
        })
      ),
      http.get(`${API}/tags/:id`, () => HttpResponse.error())
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await renameTag(session(), '2', 'refused');
    await expect(session().sync.flush()).rejects.toThrow();
    // The refused write is gone; putting its row back waits in the queue.
    expect((await db().outbox.toArray()).map(row => row.write.kind)).toEqual([
      'restoreTag',
    ]);
    // A sync does not bring the row back (the API never changed it).
    await session().sync.syncAll();
    expect((await tagRow('2'))?.attributes.name).toBe('refused');

    server.resetHandlers();
    await session().sync.flush();
    expect(await queued()).toBe(0);
    expect((await tagRow('2'))?.attributes.name).toBe('test-tag-2');
  });

  it('takes the writes that needed the row it would have made with it', async () => {
    await session().sync.syncAll();
    server.use(
      http.post(`${API}/entries`, () =>
        HttpResponse.json(errorDocument(400, CODES.invalid, 'No.'), {
          status: 400,
        })
      )
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const writes = sent();

    const entry = await createEntry(session(), 'refused', 'body', '1');
    await session().sync.flush();

    expect(writes).toEqual(['POST /api/v1/entries']);
    expect(await queued()).toBe(0);
    expect(await entryRow(entry.id)).toBeUndefined();
    expect(await inTag('1')).not.toContain(entry.id);
  });
});
