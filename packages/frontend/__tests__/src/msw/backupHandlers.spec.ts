/**
 * The E2E handlers' backup, restore, data-version, and admin user endpoints
 * against backend-v2's behavior.
 */
import {
  type Backup,
  backupSchema,
  CODES,
  DATA_VERSION_HEADER,
  dataVersionDocumentSchema,
  dataVersionListDocumentSchema,
  restoreResultSchema,
} from '@commandsnippets/api-shared';
import invariant from 'invariant';
import {describe, expect, it} from 'vitest';

import {adminUsers} from '../../../src/msw/state';
import {
  entryOf,
  getBackup,
  getEntries,
  getTags,
  restoreBackup,
  send,
  setNamedVersion,
  setupHandlerTests,
} from '../../util/handlerHarness';
import {API} from '../../util/msw';

setupHandlerTests();

describe('GET /user/backup', () => {
  it("holds the user's rows, in the API's order, with their ids", async () => {
    const backup = await getBackup();
    expect(backup.user).toEqual({id: '1', username: 'test'});
    const tags = await getTags();
    expect(backup.tags.map(({id}) => id)).toEqual(
      [...tags.data]
        .sort((a, b) => a.attributes.order - b.attributes.order)
        .map(({id}) => id)
    );
    expect(backup.entries.map(({id}) => id)).toEqual(['1', '2', '3']);
    expect(
      backup.tags_entries.map(row => [row.tag_id, row.text_entry_id])
    ).toEqual([
      ['1', '1'],
      ['1', '2'],
    ]);
    expect(backup.entry_reuses).toEqual([]);
  });

  it('leaves out what is deleted, and the taggings of it', async () => {
    expect((await send('DELETE', '/tags/1')).status).toBe(200);
    expect((await send('DELETE', '/entries/3')).status).toBe(200);
    const backup = await getBackup();
    expect(backup.tags.map(({id}) => id)).not.toContain('1');
    expect(backup.entries.map(({id}) => id)).toEqual(['1', '2']);
    expect(backup.tags_entries).toEqual([]);
  });
});

describe('POST /user/restore', () => {
  it("replaces the user's data with the backup's, made anew", async () => {
    const before = await getBackup();
    const [entry] = before.entries;
    const [first, second] = before.tags;
    invariant(entry && first && second, 'the mock has entries and tags');
    const incoming: Backup = {
      ...before,
      tags: [
        {...second, id: '90', order: 1},
        {...first, id: '91', name: 'new', order: 0},
      ],
      entries: [{...entry, id: '92', subject: 'moved'}],
      tags_entries: [
        {
          id: '93',
          tag_id: '90',
          text_entry_id: '92',
          order: 0,
          date_created: entry.date_created,
          date_updated: entry.date_updated,
        },
      ],
      entry_reuses: [
        {id: '94', text_entry_id: '92', date_created: entry.date_created},
      ],
    };

    const {status, json} = await restoreBackup(incoming);

    expect(status).toBe(200);
    expect(restoreResultSchema.parse(json)).toEqual({
      data_version: 2,
      tags: 2,
      entries: 1,
      tags_entries: 1,
      entry_reuses: 1,
    });
    const after = await getBackup();
    expect(after.tags.map(({name}) => name)).toEqual(['new', second.name]);
    expect(after.entries.map(({subject}) => subject)).toEqual(['moved']);
    expect(after.entries[0]?.id).not.toBe(entry.id);
    const [tagging] = after.tags_entries;
    expect(tagging?.text_entry_id).toBe(after.entries[0]?.id);
    // A new version: every row is new, and the old rows are not listed.
    expect(tagging?.tag_id).not.toBe(second.id);
    const entries = await getEntries();
    expect(entries.data.map(({id}) => id)).toEqual([after.entries[0]?.id]);
    expect(
      entryOf(entries, after.entries[0]?.id ?? '').attributes
    ).toMatchObject({tag_count: 1, reused_count: 1, is_deleted: false});
    // The version before is kept, as it was.
    const kept = backupSchema.parse(
      (await send('GET', '/user/backup?version=1')).json
    );
    expect({...kept, date_exported: ''}).toEqual({
      ...before,
      date_exported: '',
    });
  });

  it('refuses a backup naming a tag or entry it does not hold, changing nothing', async () => {
    const before = await getBackup();
    const [tagging] = before.tags_entries;
    invariant(tagging, 'the mock has taggings');
    const {status} = await restoreBackup({
      ...before,
      tags_entries: [{...tagging, tag_id: '999'}],
    });
    expect(status).toBe(400);
    expect({...(await getBackup()), date_exported: ''}).toEqual({
      ...before,
      date_exported: '',
    });
  });
});

describe('/user/data_versions', () => {
  const versions = async () =>
    dataVersionListDocumentSchema.parse(
      (await send('GET', '/user/data_versions')).json
    ).data;
  const restoreOwn = async () => {
    const sent = await restoreBackup(await getBackup());
    expect(sent.status).toBe(200);
    return sent;
  };

  it('lists the versions, newest first, with what each holds', async () => {
    const before = await versions();
    expect(before.map(({attributes}) => attributes)).toEqual([
      expect.objectContaining({version: 1, active: true, origin: 'initial'}),
    ]);
    await restoreOwn();
    const after = await versions();
    expect(after.map(({id, attributes}) => [id, attributes.active])).toEqual([
      ['2', true],
      ['1', false],
    ]);
    expect(after[1]?.attributes.entry_count).toBe(
      before[0]?.attributes.entry_count
    );
  });

  it('makes a version active again, its data the one read', async () => {
    const [entry] = (await getEntries()).data;
    await restoreOwn();
    const {status, json} = await send(
      'POST',
      '/user/data_versions/1/activate',
      {},
      {'Content-Type': 'application/json'}
    );
    expect(status).toBe(200);
    expect(dataVersionDocumentSchema.parse(json).data.attributes.active).toBe(
      true
    );
    expect((await getEntries()).data.map(({id}) => id)).toContain(entry?.id);
    expect(
      (
        await send(
          'POST',
          '/user/data_versions/9/activate',
          {},
          {
            'Content-Type': 'application/json',
          }
        )
      ).status
    ).toBe(404);
  });

  it('deletes a version that is not active, and never the active one', async () => {
    await restoreOwn();
    expect((await send('DELETE', '/user/data_versions/2')).status).toBe(400);
    expect((await send('DELETE', '/user/data_versions/1')).status).toBe(204);
    expect((await versions()).map(({id}) => id)).toEqual(['2']);
    expect((await send('DELETE', '/user/data_versions/1')).status).toBe(404);
  });

  it('refuses a write naming no version, changing nothing', async () => {
    const before = await getTags();
    setNamedVersion(undefined);
    for (const sent of [
      await send('POST', '/tags', {
        data: {type: 'Tag', attributes: {name: 'n'}},
      }),
      await send('DELETE', `/tags/${before.data[0]?.id}`),
      await send('POST', '/user/restore', await getBackup(), {
        'Content-Type': 'application/json',
      }),
    ]) {
      expect(sent.status).toBe(400);
      expect(sent.json.errors[0].detail).toMatch(DATA_VERSION_HEADER);
    }
    expect(await getTags()).toEqual(before);
    expect((await versions()).map(({id}) => id)).toEqual(['1']);
  });

  it('refuses a read or write naming another version', async () => {
    await restoreOwn();
    const response = await fetch(`${API}/tags`, {
      headers: {[DATA_VERSION_HEADER]: '1'},
    });
    expect(response.status).toBe(409);
    expect((await response.json()).errors[0].code).toBe(
      CODES.dataVersionChanged
    );
    expect(
      (await fetch(`${API}/tags`, {headers: {[DATA_VERSION_HEADER]: '2'}}))
        .status
    ).toBe(200);
  });
});

describe('GET /admin/users', () => {
  const usernames = async (search: string) => {
    const {json} = await send(
      'GET',
      `/admin/users?filter[search]=${encodeURIComponent(search)}`
    );
    return json.data.map(
      (user: {attributes: {username: string}}) => user.attributes.username
    );
  };

  it('searches usernames and emails case-insensitively, as the API does', async () => {
    adminUsers.push({
      id: '8',
      username: 'BobSmith',
      email: 'Bob.Smith@Example.com',
      is_staff: false,
      is_active: true,
      date_marked_for_deletion: null,
      registration_ip: null,
      registration_country: null,
    });
    expect(await usernames('bobs')).toEqual(['BobSmith']);
    expect(await usernames('SMITH@EXAMPLE')).toEqual(['BobSmith']);
    expect(await usernames('ALICE')).toEqual(['alice']);
  });
});
