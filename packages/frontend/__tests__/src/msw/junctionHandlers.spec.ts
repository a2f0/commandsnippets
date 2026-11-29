/**
 * The E2E handlers' junction writes and keyset pagination reads against
 * backend-v2's behavior.
 */
import {
  CODES,
  CURSOR_START,
  cursorOf,
  tagCursorListDocumentSchema,
  tagTextEntryCursorListDocumentSchema,
  tagTextEntryDocumentSchema,
  tagTextEntryListDocumentSchema,
  textEntryCursorListDocumentSchema,
} from '@commandsnippets/api-shared';
import invariant from 'invariant';
import {describe, expect, it} from 'vitest';

import {setRuntimeEntriesOverride} from '../../../src/msw/handlers';
import {manyEntriesResponse} from '../../../test/mocks/entries/manyEntriesResponse';
import {tagEntryDocument} from '../../util/documents';
import {
  editEntry,
  entryOf,
  getEntries,
  getTags,
  identifiers,
  junctionIds,
  latest,
  oneError,
  send,
  setupHandlerTests,
  tagOf,
} from '../../util/handlerHarness';

setupHandlerTests();

const entryIdsAndDeletion = (
  entries: ReadonlyArray<{id: string; attributes: {is_deleted: boolean}}>
) => entries.map(({id, attributes}) => [id, attributes.is_deleted]);

describe('POST /tags_entries', () => {
  it('tags the entry, and updates the counts, the linkage and the revisions', async () => {
    const [tagsBefore, entriesBefore] = [await getTags(), await getEntries()];
    const {status, json} = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('2', '1')
    );
    expect(status).toBe(201);
    const {data: junction, included} = tagTextEntryDocumentSchema.parse(json);

    // At the bottom of the tag (empty: rank 0), with a new revision.
    expect(junction.attributes.order).toBe(0);
    expect(junction.relationships).toEqual({
      tag: {data: {type: 'Tag', id: '2'}},
      text_entry: {data: {type: 'TextEntry', id: '1'}},
      user: {data: {type: 'User', id: '1'}},
    });
    expect(
      junction.attributes.date_updated >
        latest(
          (entriesBefore.included ?? []).map(resource =>
            resource.type === 'TagTextEntryThroughModel'
              ? resource.attributes.date_updated
              : ''
          )
        )
    ).toBe(true);

    // The tag, the entry and the owner, as they are now.
    expect(identifiers(included)).toEqual(['Tag:2', 'TextEntry:1', 'User:1']);
    const tags = await getTags();
    const entries = await getEntries();
    const tag = tagOf(tags, '2');
    const entry = entryOf(entries, '1');
    expect(included).toEqual([tag, entry, expect.objectContaining({id: '1'})]);

    // The triggers: the counts, the tag last used now, and a new revision
    // of the tag and of the entry, which advances the entry's other tag too.
    expect(tag.attributes).toEqual({
      ...tagOf(tagsBefore, '2').attributes,
      entry_count: 1,
      date_last_used: junction.attributes.date_created,
      date_updated: tag.attributes.date_updated,
    });
    const newestTagBefore = latest(
      tagsBefore.data.map(candidate => candidate.attributes.date_updated)
    );
    for (const id of ['1', '2']) {
      expect(tagOf(tags, id).attributes.date_updated > newestTagBefore).toBe(
        true
      );
    }
    expect(tagOf(tags, '3')).toEqual(tagOf(tagsBefore, '3'));
    expect(entry.attributes.tag_count).toBe(2);
    expect(
      entry.attributes.date_updated >
        latest(
          entriesBefore.data.map(candidate => candidate.attributes.date_updated)
        )
    ).toBe(true);
    expect(entry.relationships.text_entry_to_tag).toEqual({
      data: [
        {type: 'TagTextEntryThroughModel', id: '1'},
        {type: 'TagTextEntryThroughModel', id: junction.id},
      ],
      meta: {count: 2},
    });
    expect(junctionIds(entries)).toContain(junction.id);
  });

  it('answers with the junction there is, changing nothing', async () => {
    const first = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('2', '1')
    );
    const [tags, entries] = [await getTags(), await getEntries()];
    const again = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('2', '1')
    );
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(await getTags()).toEqual(tags);
    expect(await getEntries()).toEqual(entries);

    // Entry 1 is in tag 1 already, as junction 1.
    const {json} = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('1', '1')
    );
    expect(tagTextEntryDocumentSchema.parse(json).data.id).toBe('1');
  });

  it('ranks each new junction below the tag others', async () => {
    const ranks: number[] = [];
    for (const entryId of ['1', '2']) {
      const {json} = await send(
        'POST',
        '/tags_entries',
        tagEntryDocument('3', entryId)
      );
      ranks.push(tagTextEntryDocumentSchema.parse(json).data.attributes.order);
    }
    expect(ranks).toEqual([0, 1]);
    expect(tagOf(await getTags(), '3').attributes.entry_count).toBe(2);
  });

  it('reports every invalid relationship', async () => {
    const {status, json} = await send('POST', '/tags_entries', {
      data: {
        type: 'TagTextEntryThroughModel',
        relationships: {text_entry: {data: {type: 'TextEntry', id: '99'}}},
      },
    });
    expect(status).toBe(400);
    expect(json).toEqual({
      errors: [
        ...oneError(
          400,
          CODES.required,
          'This field is required.',
          '/data/relationships/tag'
        ).errors,
        ...oneError(
          400,
          CODES.doesNotExist,
          'Invalid pk "99" - object does not exist.',
          '/data/relationships/text_entry'
        ).errors,
      ],
    });
  });

  it('writes to the runtime override of the entries, not to its source', async () => {
    const source = structuredClone(manyEntriesResponse);
    setRuntimeEntriesOverride(manyEntriesResponse);
    const [entry] = manyEntriesResponse.data;
    invariant(entry, 'the override has entries');
    const {status, json} = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('4', entry.id)
    );
    expect(status).toBe(201);
    const {data} = tagTextEntryDocumentSchema.parse(json);
    expect(junctionIds(await getEntries())).toContain(data.id);
    expect(manyEntriesResponse).toEqual(source);
  });
});

describe('DELETE /tags_entries/:id', () => {
  it("keeps the counts right when the runtime override's junctions go", async () => {
    setRuntimeEntriesOverride(manyEntriesResponse);
    const tagOne = (manyEntriesResponse.included ?? []).filter(
      resource =>
        resource.type === 'TagTextEntryThroughModel' &&
        resource.relationships.tag.data.id === '1'
    );
    expect(tagOne.length).toBeGreaterThanOrEqual(3);
    for (const junction of tagOne.slice(0, 3)) {
      expect(
        (await send('DELETE', `/tags_entries/${junction.id}`)).status
      ).toBe(200);
    }
    // getTags parses with the schema, which refuses a negative count.
    expect(tagOf(await getTags(), '1')?.attributes.entry_count).toBe(
      tagOne.length - 3
    );
  });

  it('untags the entry, and updates the counts, the linkage and the revisions', async () => {
    const {json} = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('2', '1')
    );
    const junction = tagTextEntryDocumentSchema.parse(json).data;
    const [tagsBefore, entriesBefore] = [await getTags(), await getEntries()];

    const {status} = await send('DELETE', `/tags_entries/${junction.id}`);
    expect(status).toBe(200);

    const tags = await getTags();
    const entries = await getEntries();
    const entry = entryOf(entries, '1');
    expect(tagOf(tags, '2').attributes).toMatchObject({
      entry_count: 0,
      date_last_used: null,
    });
    // The tag it left, and the one it is still in, advance.
    const newestTagBefore = latest(
      tagsBefore.data.map(candidate => candidate.attributes.date_updated)
    );
    for (const id of ['1', '2']) {
      expect(tagOf(tags, id).attributes.date_updated > newestTagBefore).toBe(
        true
      );
    }
    expect(entry.attributes.tag_count).toBe(1);
    expect(
      entry.attributes.date_updated >
        latest(
          entriesBefore.data.map(candidate => candidate.attributes.date_updated)
        )
    ).toBe(true);
    expect(entry.relationships.text_entry_to_tag).toEqual({
      data: [{type: 'TagTextEntryThroughModel', id: '1'}],
      meta: {count: 1},
    });
    expect(junctionIds(entries)).not.toContain(junction.id);
  });

  it('dates the tag last used by its newest remaining junction', async () => {
    const {status} = await send('DELETE', '/tags_entries/1');
    expect(status).toBe(200);
    const tag = tagOf(await getTags(), '1');
    expect(tag.attributes.entry_count).toBe(1);
    // Junction 2's.
    expect(tag.attributes.date_last_used).toBe('2020-04-13T18:20:00');
  });

  it('keeps the deleted junction, which tagging the pair again restores', async () => {
    const tagged = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('3', '2')
    );
    expect(tagged.status).toBe(201);
    const first = tagTextEntryDocumentSchema.parse(tagged.json).data;
    expect((await send('DELETE', `/tags_entries/${first.id}`)).status).toBe(
      200
    );
    const listed = tagTextEntryListDocumentSchema.parse(
      (await send('GET', '/tags_entries?filter[tag.id]=3')).json
    );
    expect(listed.data).toEqual([
      expect.objectContaining({
        id: first.id,
        attributes: expect.objectContaining({is_deleted: true}),
      }),
    ]);
    // Restored, not made: 200, as the API answers.
    const restored = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('3', '2')
    );
    expect(restored.status).toBe(200);
    const again = tagTextEntryDocumentSchema.parse(restored.json).data;
    expect(again.id).toBe(first.id);
    expect(again.attributes.is_deleted).toBe(false);
    // A new junction still gets an id no junction had.
    const made = await send(
      'POST',
      '/tags_entries',
      tagEntryDocument('4', '2')
    );
    expect(made.status).toBe(201);
    const other = tagTextEntryDocumentSchema.parse(made.json).data;
    expect(Number(other.id)).toBeGreaterThan(Number(first.id));
  });

  it('answers an unknown junction with a 404', async () => {
    const {status, json} = await send('DELETE', '/tags_entries/99');
    expect(status).toBe(404);
    expect(json).toEqual(
      oneError(
        404,
        CODES.notFound,
        'No TagTextEntryThroughModel matches the given query.'
      )
    );
  });
});

describe('keyset pages (the sync reads)', () => {
  it('list every row past the cursor in revision order, a page at a time', async () => {
    const first = tagCursorListDocumentSchema.parse(
      (await send('GET', `/tags?page[after]=${CURSOR_START}&page[size]=3`)).json
    );
    expect(first.data.map(({id}) => id)).toEqual(['1', '2', '3']);
    invariant(first.links.next, 'a page follows');
    const last = first.data.at(-1);
    invariant(last, 'the page has rows');
    const second = tagCursorListDocumentSchema.parse(
      (
        await send(
          'GET',
          `/tags?page[after]=${encodeURIComponent(cursorOf(last))}&page[size]=3`
        )
      ).json
    );
    expect(second.data.map(({id}) => id)).toEqual(['4']);
    expect(second.links.next).toBeNull();
  });

  it('list a deleted entry, with a new revision', async () => {
    expect((await send('DELETE', '/entries/2')).status).toBe(200);
    const page = textEntryCursorListDocumentSchema.parse(
      (await send('GET', `/entries?page[after]=${CURSOR_START}`)).json
    );
    // Its revision advanced past the others'.
    expect(entryIdsAndDeletion(page.data)).toEqual([
      ['1', false],
      ['3', false],
      ['2', true],
    ]);
  });

  it('keep a deleted tag, with a new revision', async () => {
    const before = tagOf(await getTags(), '3').attributes.date_updated;
    expect((await send('DELETE', '/tags/3')).status).toBe(200);
    const tag = tagOf(await getTags(), '3');
    expect(tag.attributes.is_deleted).toBe(true);
    expect(tag.attributes.date_updated > before).toBe(true);
  });

  it('filter by a revision strictly newer, whatever the id', async () => {
    // Tag 1's revision exactly: tags with it are not changed since.
    const tag = tagOf(await getTags(), '1');
    const since = await send(
      'GET',
      `/tags_entries?filter[date_updated.gt]=${encodeURIComponent('2020-04-13T18:20:00')}`
    );
    expect(since.json.data).toEqual([]);
    const tags = tagCursorListDocumentSchema.parse(
      (
        await send(
          'GET',
          `/tags?page[after]=${CURSOR_START}&filter[date_updated.gt]=${encodeURIComponent(tag.attributes.date_updated)}`
        )
      ).json
    );
    expect(tags.data.map(({id}) => id)).toEqual(['2', '3', '4']);
  });

  it("list a tag's junctions changed by an edit of their entry", async () => {
    const tagOne = async (after = CURSOR_START) =>
      tagTextEntryCursorListDocumentSchema.parse(
        (
          await send(
            'GET',
            `/tags_entries?filter[tag.id]=1&page[after]=${encodeURIComponent(after)}&include=text_entry`
          )
        ).json
      );
    const all = await tagOne();
    const last = all.data.at(-1);
    invariant(last, 'tag 1 has junctions');
    expect(all.included?.map(({id}) => id)).toEqual(['1', '2']);
    expect((await tagOne(cursorOf(last))).data).toEqual([]);

    await send('PATCH', '/entries/2', editEntry('2', {body: 'edited'}));
    const changed = await tagOne(cursorOf(last));
    expect(changed.data.map(({id}) => id)).toEqual(['2']);
    expect(changed.included).toEqual([
      expect.objectContaining({
        id: '2',
        attributes: expect.objectContaining({body: 'edited'}),
      }),
    ]);
  });
});
