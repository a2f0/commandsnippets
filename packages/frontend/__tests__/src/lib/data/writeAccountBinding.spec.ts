/**
 * Account-binding and multi-account write guards against the mock API.
 */
import {CURSOR_START} from '@commandsnippets/api-shared/cursor';
import {
  CODES,
  EXPECTED_USER_HEADER,
  EXPECTED_USER_ID_HEADER,
} from '@commandsnippets/api-shared/messages';
import {act} from '@testing-library/react';
import {Dexie} from 'dexie';
import invariant from 'invariant';
import {HttpResponse, http} from 'msw/http';
import {describe, expect, it, vi} from 'vitest';
import {apiClient} from '../../../../src/lib/api/apiClient';
import {UserMismatchError} from '../../../../src/lib/api/errors';
import {createTag, reorderTags} from '../../../../src/lib/data/writes';
import {OWNER_ID_KEY} from '../../../../src/lib/db/database';
import {AccountChangedError} from '../../../../src/lib/sync/accountBinding';
import {claimData, syncSession} from '../../../../src/lib/sync/session';
import {errorDocument} from '../../../../src/msw/documents';
import {API, offlineForWrites, server} from '../../../util/msw';
import {store, TEST_USER} from '../../../util/signIn';
import {tag} from '../../../util/storeFixtures';
import {
  db,
  queued,
  sent,
  session,
  setupWriteTests,
  tagRow,
} from '../../../util/writesHarness';

setupWriteTests();

/** Hold the next GET response at `API + path` until `release()` is called. */
function holdNextGet(path: string) {
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  server.use(
    http.get(
      `${API}${path}`,
      async ({request}) => {
        const body = await (await fetch(request.url)).json();
        arrived.resolve();
        await release.promise;
        return HttpResponse.json(body);
      },
      {once: true}
    )
  );
  return {arrived: arrived.promise, release: () => release.resolve()};
}

describe('the writes', () => {
  it("store no other user's rows that the queue reads after an account switch", async () => {
    await session().sync.syncAll();
    const listed = await apiClient.getTagsAfter(CURSOR_START);
    const [first] = listed.data;
    invariant(first, 'the API should list a tag');
    offlineForWrites();
    await reorderTags(session(), '4', '2');
    // The reorder reaches the API; then another tab signs in as someone
    // else, whose cookie it is: a read naming this tab's user is refused, as
    // the API refuses it, and one naming none answers with their tags.
    server.resetHandlers();
    const named: Array<string | null> = [];
    server.use(
      http.get(`${API}/tags`, ({request}) => {
        named.push(request.headers.get(EXPECTED_USER_HEADER));
        return request.headers.get(EXPECTED_USER_HEADER) === null
          ? HttpResponse.json({
              ...listed,
              data: [
                {
                  ...first,
                  id: '99',
                  attributes: {...first.attributes, name: 'theirs'},
                  relationships: {user: {data: {type: 'User', id: '2'}}},
                },
              ],
            })
          : HttpResponse.json(
              errorDocument(409, CODES.userMismatch, 'Another user.'),
              {status: 409}
            );
      })
    );

    await expect(session().sync.flush()).rejects.toThrow(UserMismatchError);
    expect(named).toEqual([TEST_USER]);
    expect(await tagRow('99')).toBeUndefined();
  });

  it("are refused by another account that took this one's name since, never written into it", async () => {
    // Bound to the mock API's account (1) by a first write.
    await createTag(session(), 'first');
    await session().sync.flush();
    // The account behind the cookie is now another of the same name (2):
    // the API refuses a request naming any other account.
    const named: Array<string | null> = [];
    server.use(
      http.all(`${API}/*`, ({request}) => {
        const id = request.headers.get(EXPECTED_USER_ID_HEADER);
        if (request.method !== 'GET') {
          named.push(id);
        }
        return id !== null && id !== '2'
          ? HttpResponse.json(
              errorDocument(409, CODES.userMismatch, 'Another account.'),
              {status: 409}
            )
          : undefined;
      })
    );

    await createTag(session(), 'second');
    await vi.waitFor(() => expect(store.loggedInUser).toBeNull());
    expect(named).toEqual(['1']);
    server.resetHandlers();
    const listed = await apiClient.getTagsAfter(CURSOR_START);
    expect(listed.data.map(tag => tag.attributes.name)).not.toContain('second');
  });

  it("store nothing of an account's answer arriving after the data was bound to another", async () => {
    await session().sync.syncAll();
    // The create reaches the API, but its answer is held back...
    const held = Promise.withResolvers<void>();
    const sending = Promise.withResolvers<void>();
    server.use(
      http.post(
        `${API}/tags`,
        async ({request}) => {
          const answer = await fetch(request.url, {
            method: 'POST',
            headers: request.headers,
            body: await request.text(),
          });
          sending.resolve();
          await held.promise;
          return HttpResponse.json(await answer.json(), {status: 201});
        },
        {once: true}
      )
    );
    const flushing = (async () => {
      await createTag(session(), 'first-account');
      await session()
        .sync.flush()
        .catch(() => undefined);
    })();
    await sending.promise;
    // ...while another account of the name signs in here.
    await claimData(TEST_USER, '2');
    held.resolve();
    await flushing;

    const names = (
      await db().tags.where('owner').equals(TEST_USER).toArray()
    ).map(tag => tag.attributes.name);
    expect(names).not.toContain('first-account');
    expect((await db().cursors.get([TEST_USER, OWNER_ID_KEY]))?.after).toBe(
      '2'
    );
  });

  it("store nothing of a sync's pages once the data is bound to another, whenever that is", async () => {
    // The sync binds the data, then asks for the newest junction: held back
    // while another account of the name signs in here.
    const gate = holdNextGet('/tags_entries');
    const syncing = session()
      .sync.syncAll()
      .catch((error: unknown) => error);
    await gate.arrived;
    await claimData(TEST_USER, '2');
    gate.release();

    expect(await syncing).toBeInstanceOf(AccountChangedError);
    expect(await db().tags.where('owner').equals(TEST_USER).count()).toBe(0);
  });

  it("store nothing of a sync's page arriving after the data was bound to another", async () => {
    const gate = holdNextGet('/tags');
    const syncing = session()
      .sync.syncAll()
      .catch((error: unknown) => error);
    await gate.arrived;
    await claimData(TEST_USER, '2');
    gate.release();

    expect(await syncing).toBeInstanceOf(AccountChangedError);
    expect(await db().tags.where('owner').equals(TEST_USER).count()).toBe(0);
  });

  it("never sign out an account that took the data while an older account's flush sent its queue", async () => {
    await session().sync.syncAll();
    offlineForWrites();
    await createTag(session(), 'one');
    await createTag(session(), 'two');
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();
    // The first write is sent; the second is held back while another
    // account of the name signs in here, which then refuses it as the first
    // account's.
    const held = Promise.withResolvers<void>();
    const sending = Promise.withResolvers<void>();
    let posts = 0;
    server.use(
      http.post(`${API}/tags`, async () => {
        posts += 1;
        if (posts === 1) {
          return undefined;
        }
        sending.resolve();
        await held.promise;
        return HttpResponse.json(
          errorDocument(409, CODES.userMismatch, 'Another account.'),
          {status: 409}
        );
      })
    );
    const flushing = session()
      .sync.flush()
      .catch((error: unknown) => error);
    await sending.promise;
    await claimData(TEST_USER, '2');
    held.resolve();

    expect(await flushing).toBeInstanceOf(AccountChangedError);
    expect(store.loggedInUser).toBe(TEST_USER);
  });

  it("never undo a sign-in's binding with an older account's answer", async () => {
    // A sync asks the API which account it reads; the answer is held back...
    const gate = holdNextGet('/user/');
    const syncing = session()
      .sync.syncAll()
      .catch((error: unknown) => error);
    await gate.arrived;
    // ...while another account of the name signs in here, and queues a write.
    await claimData(TEST_USER, '2');
    await db().outbox.add({
      owner: TEST_USER,
      made: '2026-01-01T00:00:00.000000',
      writeId: 'write-2',
      write: {kind: 'deleteTag', tagId: '1'},
      rows: [`${TEST_USER}|Tag|1`],
    });
    gate.release();

    expect(await syncing).toBeInstanceOf(AccountChangedError);
    expect((await db().cursors.get([TEST_USER, OWNER_ID_KEY]))?.after).toBe(
      '2'
    );
    expect(await queued()).toBe(1);
  });

  it('are never sent from data an older version kept for another account of the name', async () => {
    // Synced before accounts were bound (no account recorded): its rows
    // name account 99. A write is queued while the API is unreachable.
    server.use(http.all(`${API}/*`, () => HttpResponse.error()));
    await db().tags.put({
      ...tag('old', {name: 'old-account'}),
      relationships: {user: {data: {type: 'User', id: '99'}}},
      owner: TEST_USER,
    });
    await createTag(session(), 'theirs');
    await expect(session().sync.flush()).rejects.toThrow();
    expect(await db().cursors.get([TEST_USER, OWNER_ID_KEY])).toBeUndefined();
    server.resetHandlers();
    const writes = sent();

    await session().sync.flush();
    expect(writes).toEqual([]);
    expect(await queued()).toBe(0);
    expect(await tagRow('old')).toBeUndefined();
  });

  it("are never sent, nor shown, as another account's of the same name", async () => {
    // A queue and data kept here for another account of this name (deleted
    // since, its name taken again by the mock API's user), made while the
    // API could not be reached at all.
    server.use(http.all(`${API}/*`, () => HttpResponse.error()));
    await createTag(session(), 'theirs');
    await expect(session().sync.flush()).rejects.toThrow();
    await db().cursors.put({owner: TEST_USER, key: OWNER_ID_KEY, after: '99'});
    server.resetHandlers();
    const writes = sent();

    await session().sync.flush();
    expect(writes).toEqual([]);
    expect(await queued()).toBe(0);
    expect(
      (await db().tags.where('owner').equals(TEST_USER).toArray()).map(
        tag => tag.attributes.name
      )
    ).not.toContain('theirs');
    expect((await db().cursors.get([TEST_USER, OWNER_ID_KEY]))?.after).toBe(
      '1'
    );
  });

  it("are never sent as another's: the tab leaves, the queue stays", async () => {
    // This tab signed in as alice; another has signed in as the mock API's
    // user since, and the cookie is theirs.
    act(() => store.setLoggedInUser('alice'));
    const alice = syncSession('alice');
    const writes = sent();

    await createTag(alice, 'theirs');

    // The API reads another user: nothing is sent, and the tab signs out;
    // alice's queued write stays, for her next sign-in.
    await vi.waitFor(() => expect(store.loggedInUser).toBeNull());
    expect(writes).toEqual([]);
    expect(await Dexie.exists(alice.db.name)).toBe(true);
    expect(await syncSession('alice').db.outbox.count()).toBe(1);
  });
});
