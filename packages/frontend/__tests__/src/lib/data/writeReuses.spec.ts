/**
 * Entry reuse (copy) writes and history reads against the mock API.
 */
import invariant from 'invariant';
import {describe, expect, it, vi} from 'vitest';
import {apiClient} from '../../../../src/lib/api/apiClient';
import {ReadOnlyError, reuseEntry} from '../../../../src/lib/data/writes';
import {syncSession} from '../../../../src/lib/sync/session';
import {apiClientMethods} from '../../../util/apiClientMethods';
import {offlineForWrites, server} from '../../../util/msw';
import {store, TEST_USER} from '../../../util/signIn';
import {
  entryRow,
  queued,
  sent,
  session,
  setupWriteTests,
} from '../../../util/writesHarness';

setupWriteTests();

describe('a reuse (a copy)', () => {
  const reusedCount = async (id: string) =>
    (await entryRow(id))?.attributes.reused_count;
  const apiCount = async (id: string) =>
    (await apiClient.forVersion(1).getEntry(id)).data.attributes.reused_count;

  it('is counted at once, and the API counts it once, though retried', async () => {
    await session().sync.syncAll();
    const reuse = vi.spyOn(apiClientMethods, 'reuseEntry');
    offlineForWrites();

    await reuseEntry(session(), '1');
    expect(await reusedCount('1')).toBe(1);
    expect(await queued()).toBe(1);
    await expect(session().sync.flush()).rejects.toThrow();
    server.resetHandlers();
    await session().sync.flush();

    expect(await queued()).toBe(0);
    expect(await reusedCount('1')).toBe(1);
    expect(await apiCount('1')).toBe(1);
    // Both attempts named the same reuse.
    const clientIds = reuse.mock.calls.map(([, clientId]) => clientId);
    expect(clientIds).toHaveLength(2);
    expect(new Set(clientIds).size).toBe(1);
  });

  it('whose answer was lost is counted once when retried', async () => {
    await session().sync.syncAll();
    const reuseId = '00000000-0000-4000-8000-000000000001';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce(reuseId);
    await reuseEntry(session(), '1');
    // Its first attempt reached the API, but the answer never came back.
    await apiClient.forVersion(1).reuseEntry('1', reuseId);

    await session().sync.flush();

    expect(await apiCount('1')).toBe(1);
    expect(await reusedCount('1')).toBe(1);
  });

  it('keeps its count through a sync before it is sent', async () => {
    await session().sync.syncAll();
    offlineForWrites();
    await reuseEntry(session(), '1');
    await session().sync.syncAll();
    expect(await reusedCount('1')).toBe(1);

    server.resetHandlers();
    await session().sync.flush();
    expect(await reusedCount('1')).toBe(1);
  });

  it('leaves the entry where it was in lists sorted by revision', async () => {
    await session().sync.syncAll();
    const before = (await entryRow('1'))?.attributes.date_updated;
    await reuseEntry(session(), '1');
    await session().sync.flush();
    expect((await entryRow('1'))?.attributes.date_updated).toBe(before);
  });

  it('is never made where the data is read-only', async () => {
    store.setIsStaff(true);
    const writes = sent();
    await expect(
      reuseEntry(syncSession(TEST_USER, 'alice'), '71')
    ).rejects.toThrow(ReadOnlyError);
    expect(writes).toEqual([]);
  });

  it("made on another device is read with the entry's reuses", async () => {
    await session().sync.syncAll();
    await apiClient.forVersion(1).reuseEntry('1', 'another-device');
    // Its revision did not move: a sync does not read it again.
    await session().sync.syncAll();
    expect(await reusedCount('1')).toBe(0);

    const reuses = (await session().sync.entryReuses('1'))?.data ?? null;
    expect(reuses).toHaveLength(1);
    expect(await reusedCount('1')).toBe(1);
  });

  it("are listed newest first, this device's queued ones too", async () => {
    await session().sync.syncAll();
    offlineForWrites();
    await reuseEntry(session(), '1');
    await reuseEntry(session(), '1');
    await reuseEntry(session(), '2');
    server.resetHandlers();

    const reuses = (await session().sync.entryReuses('1'))?.data ?? null;

    expect(await queued()).toBe(0);
    invariant(reuses !== null, 'the owner reads them');
    expect(reuses).toHaveLength(2);
    const [newest, oldest] = reuses;
    invariant(newest && oldest, 'two reuses');
    expect(
      newest.attributes.date_created > oldest.attributes.date_created
    ).toBe(true);
  });

  it('flushes copies across the whole profile without an entry filter', async () => {
    await session().sync.syncAll();
    offlineForWrites();
    await reuseEntry(session(), '1');
    await reuseEntry(session(), '2');
    server.resetHandlers();
    const pages = vi.spyOn(apiClientMethods, 'getEntryReuses');
    const reuses = (await session().sync.entryReuses())?.data ?? null;
    expect(await queued()).toBe(0);
    expect(
      reuses?.map(reuse => reuse.relationships.text_entry.data.id)
    ).toEqual(['2', '1']);
    expect(pages).toHaveBeenCalledWith(undefined, 1);
  });

  it.each(['1', undefined])(
    'reads only the requested page for entry %s or the whole profile',
    async entryId => {
      await session().sync.syncAll();
      for (let index = 0; index < 101; index += 1) {
        await apiClient
          .forVersion(1)
          .reuseEntry(entryId ?? (index % 2 ? '1' : '2'), `reuse-${index}`);
      }
      const pages = vi.spyOn(apiClientMethods, 'getEntryReuses');
      const first = await session().sync.entryReuses(entryId);
      expect(first?.data).toHaveLength(50);
      expect(first?.meta.pagination.count).toBe(101);
      expect(pages.mock.calls.map(([, page]) => page)).toEqual([1]);
      const second = await session().sync.entryReuses(entryId, 2);
      const third = await session().sync.entryReuses(entryId, 3);
      const all = [
        ...(first?.data ?? []),
        ...(second?.data ?? []),
        ...(third?.data ?? []),
      ];
      expect(all).toHaveLength(101);
      expect(new Set(all.map(reuse => reuse.id)).size).toBe(101);
      expect(pages.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3]);
    }
  );

  it('are not read where the data is read-only', async () => {
    store.setIsStaff(true);
    expect(await syncSession(TEST_USER, 'alice').sync.entryReuses('71')).toBe(
      null
    );
    expect(await syncSession(TEST_USER, 'alice').sync.entryReuses()).toBe(null);
  });
});
