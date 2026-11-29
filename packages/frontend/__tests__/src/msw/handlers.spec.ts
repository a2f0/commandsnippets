/**
 * The E2E handlers' tag, entry, and reorder writes against backend-v2's
 * behavior: what each answers and how the mock state (counters, junctions,
 * revisions) changes, as later reads show it. contract.spec.ts checks the
 * documents' shapes.
 */
import {
  CLIENT_WRITE_ID_HEADER,
  CODES,
  type TagTextEntry,
  tagDocumentSchema,
  textEntryDocumentSchema,
} from '@commandsnippets/api-shared';
import {describe, expect, it} from 'vitest';

import {JSON_API, reorderDocument} from '../../util/documents';
import {
  editEntry,
  entryOf,
  getEntries,
  getTags,
  identifiers,
  latest,
  oneError,
  renameTag,
  send,
  setupHandlerTests,
  tagOf,
} from '../../util/handlerHarness';

setupHandlerTests();

describe('PATCH /tags/:id', () => {
  it('renames the tag with a new revision, which the tags then list', async () => {
    const before = await getTags();
    const {status, json} = await send(
      'PATCH',
      '/tags/2',
      renameTag('2', '  renamed  ')
    );
    expect(status).toBe(200);
    const {data, included} = tagDocumentSchema.parse(json);
    expect(data.attributes).toEqual({
      ...tagOf(before, '2').attributes,
      name: 'renamed',
      date_updated: data.attributes.date_updated,
    });
    expect(
      data.attributes.date_updated >
        latest(before.data.map(tag => tag.attributes.date_updated))
    ).toBe(true);
    expect(identifiers(included)).toEqual(['User:1']);
    expect(tagOf(await getTags(), '2')).toEqual(data);
  });

  it('(un)deletes the tag', async () => {
    const {json} = await send('PATCH', '/tags/2', {
      data: {type: 'Tag', id: '2', attributes: {is_deleted: 'true'}},
    });
    expect(tagDocumentSchema.parse(json).data.attributes.is_deleted).toBe(true);
    expect(tagOf(await getTags(), '2').attributes.is_deleted).toBe(true);
  });

  it('refuses the name of another of the user tags', async () => {
    const {status, json} = await send(
      'PATCH',
      '/tags/2',
      renameTag('2', 'test-tag-1')
    );
    expect(status).toBe(400);
    expect(json).toEqual(
      oneError(
        400,
        CODES.unique,
        'The fields name, user must make a unique set.'
      )
    );
    expect(tagOf(await getTags(), '2').attributes.name).toBe('test-tag-2');
  });

  it('keeps the name the tag has', async () => {
    const {status} = await send(
      'PATCH',
      '/tags/2',
      renameTag('2', 'test-tag-2')
    );
    expect(status).toBe(200);
  });

  it('reports every invalid attribute', async () => {
    const {status, json} = await send('PATCH', '/tags/2', {
      data: {
        type: 'Tag',
        id: '2',
        attributes: {name: 'x'.repeat(25), is_deleted: 'maybe'},
      },
    });
    expect(status).toBe(400);
    expect(json).toEqual({
      errors: [
        ...oneError(
          400,
          CODES.maxLength,
          'Ensure this field has no more than 24 characters.',
          '/data/attributes/name'
        ).errors,
        ...oneError(
          400,
          CODES.invalid,
          'Must be a valid boolean.',
          '/data/attributes/is_deleted'
        ).errors,
      ],
    });
  });

  it.each([
    [
      'an unknown tag',
      '/tags/99',
      renameTag('99', 'x'),
      JSON_API,
      oneError(404, CODES.notFound, 'No Tag matches the given query.'),
    ],
    [
      'a body that is not JSON',
      '/tags/2',
      renameTag('2', 'x'),
      {'Content-Type': 'text/plain'},
      oneError(
        415,
        CODES.unsupportedMediaType,
        'Unsupported media type "text/plain" in request.'
      ),
    ],
    [
      'another type',
      '/tags/2',
      {data: {type: 'TextEntry', id: '2', attributes: {}}},
      JSON_API,
      oneError(
        409,
        CODES.conflict,
        "The resource object's type (TextEntry) is not the type that constitute the collection represented by the endpoint (Tag)."
      ),
    ],
    [
      'another id',
      '/tags/2',
      renameTag('3', 'x'),
      JSON_API,
      oneError(
        409,
        CODES.conflict,
        "The resource object's id (3) does not match the endpoint's id (2)."
      ),
    ],
    [
      'no id',
      '/tags/2',
      {data: {type: 'Tag', attributes: {name: 'x'}}},
      JSON_API,
      oneError(
        400,
        CODES.parseError,
        "The resource identifier object must contain an 'id' member"
      ),
    ],
  ])(
    'answers %s as the API does',
    async (_name, path, body, headers, error) => {
      const {status, json} = await send('PATCH', path, body, headers);
      expect(json).toEqual(error);
      expect(status).toBe(Number(error.errors[0]?.status));
    }
  );
});

describe('POST /entries', () => {
  it('creates an untagged entry, which the entries then list', async () => {
    const before = await getEntries();
    const {status, json} = await send('POST', '/entries', {
      data: {type: 'TextEntry', attributes: {subject: ' new ', body: 'body'}},
    });
    expect(status).toBe(201);
    const {data, included} = textEntryDocumentSchema.parse(json);
    expect(data).toEqual({
      type: 'TextEntry',
      id: '4',
      attributes: {
        subject: 'new',
        body: 'body',
        kind: 'snippet',
        date_updated: data.attributes.date_updated,
        date_created: data.attributes.date_created,
        is_public: false,
        reused_count: 0,
        is_deleted: false,
        tag_count: 0,
        client_id: null,
      },
      relationships: {
        user: {data: {type: 'User', id: '1'}},
        text_entry_to_tag: {data: [], meta: {count: 0}},
      },
    });
    expect(
      data.attributes.date_updated >
        latest(before.data.map(entry => entry.attributes.date_updated))
    ).toBe(true);
    expect(identifiers(included)).toEqual(['User:1']);
    expect(entryOf(await getEntries(), '4')).toEqual(data);
  });

  it('creates a shortcut when the create names that kind', async () => {
    const {status, json} = await send('POST', '/entries', {
      data: {
        type: 'TextEntry',
        attributes: {subject: 'split', body: 'cmd + d', kind: 'shortcut'},
      },
    });
    expect(status).toBe(201);
    expect(textEntryDocumentSchema.parse(json).data.attributes.kind).toBe(
      'shortcut'
    );
  });

  it('keeps a deleted entry, whose id no new entry gets', async () => {
    expect((await send('DELETE', '/entries/3')).status).toBe(200);
    const {json} = await send('POST', '/entries', {
      data: {type: 'TextEntry', attributes: {subject: 'new', body: 'body'}},
    });
    const {data} = textEntryDocumentSchema.parse(json);
    expect(data.id).toBe('4');
    expect(entryOf(await getEntries(), '3')?.attributes.is_deleted).toBe(true);
  });

  it('reports every invalid attribute', async () => {
    const {status, json} = await send('POST', '/entries', {
      data: {type: 'TextEntry', attributes: {subject: 7, body: null}},
    });
    expect(status).toBe(400);
    // A number is a string to DRF.
    expect(json).toEqual(
      oneError(
        400,
        CODES.null,
        'This field may not be null.',
        '/data/attributes/body'
      )
    );
    expect((await getEntries()).data).toHaveLength(3);
  });

  it('makes an entry once per client id, as the API does', async () => {
    const create = async () =>
      textEntryDocumentSchema.parse(
        (
          await send('POST', '/entries', {
            data: {
              type: 'TextEntry',
              attributes: {subject: 'once', body: 'b', client_id: 'local-e'},
            },
          })
        ).json
      ).data;
    const made = await create();
    expect(made.attributes.client_id).toBe('local-e');
    expect((await create()).id).toBe(made.id);
    expect((await getEntries()).data).toHaveLength(4);
  });
});

describe('POST /tags', () => {
  const create = async (name: string, clientId?: string) =>
    tagDocumentSchema.parse(
      (
        await send('POST', '/tags', {
          data: {
            type: 'Tag',
            attributes: {
              name,
              ...(clientId === undefined ? {} : {client_id: clientId}),
            },
          },
        })
      ).json
    ).data;

  it('makes a tag once per client id, whatever it is called by the retry', async () => {
    const made = await create('first', 'local-t');
    expect(made.attributes.client_id).toBe('local-t');
    await send('PATCH', `/tags/${made.id}`, renameTag(made.id, 'second'));
    const again = await create('first', 'local-t');
    expect(again.id).toBe(made.id);
    expect(again.attributes.name).toBe('second');
    expect((await getTags()).data).toHaveLength(5);
  });

  it('answers a retry with the tag of the name it answered with, renamed since', async () => {
    const tag = await create('test-tag-1', 'local-mine');
    expect(tag.id).toBe('1');
    await send('PATCH', '/tags/1', renameTag('1', 'moved'));
    const again = await create('test-tag-1', 'local-mine');
    expect(again.id).toBe('1');
    expect(again.attributes.name).toBe('moved');
    expect((await getTags()).data).toHaveLength(4);
  });
});

describe('POST /tags/reorder and /tags_entries/reorder', () => {
  const reorder = (
    path: string,
    type: 'Tag' | 'TagTextEntryThroughModel',
    top: string,
    bottom: string
  ) => send('POST', path, reorderDocument(type, top, bottom));
  const ranks = (rows: Array<{id: string; attributes: {order: number}}>) =>
    [...rows]
      .sort((a, b) => a.attributes.order - b.attributes.order)
      .map(({id}) => id);

  it('move a tag directly above another, the tags between shifting, each with a new revision', async () => {
    const before = await getTags();
    expect(ranks(before.data)).toEqual(['1', '2', '3', '4']);
    expect((await reorder('/tags/reorder', 'Tag', '4', '2')).status).toBe(200);
    const after = await getTags();
    expect(ranks(after.data)).toEqual(['1', '4', '2', '3']);
    // The rows whose rank changed get a new revision; the others keep theirs.
    const newest = latest(before.data.map(tag => tag.attributes.date_updated));
    for (const id of ['2', '3', '4']) {
      expect(tagOf(after, id).attributes.date_updated > newest).toBe(true);
    }
    expect(tagOf(after, '1')).toEqual(tagOf(before, '1'));

    // Downward too: 4 above 3.
    await reorder('/tags/reorder', 'Tag', '4', '3');
    expect(ranks((await getTags()).data)).toEqual(['1', '2', '4', '3']);
  });

  it('move an entry directly above another in a tag', async () => {
    const junctions = async () =>
      ((await getEntries()).included ?? []).filter(
        (resource): resource is TagTextEntry =>
          resource.type === 'TagTextEntryThroughModel'
      );
    // Entries 1 and 2 are in tag 1.
    expect(ranks(await junctions())).toEqual(['1', '2']);
    const response = await reorder(
      '/tags_entries/reorder',
      'TagTextEntryThroughModel',
      '2',
      '1'
    );
    expect(response.status).toBe(200);
    expect(ranks(await junctions())).toEqual(['2', '1']);
  });

  it('make a reorder the client names once, as the API does', async () => {
    const named = (top: string, bottom: string, writeId: string) =>
      send('POST', '/tags/reorder', reorderDocument('Tag', top, bottom), {
        ...JSON_API,
        [CLIENT_WRITE_ID_HEADER]: writeId,
      });
    await named('4', '2', 'move-1');
    await reorder('/tags/reorder', 'Tag', '2', '4');
    expect(ranks((await getTags()).data)).toEqual(['1', '2', '4', '3']);
    // Its retry: nothing moves.
    expect((await named('4', '2', 'move-1')).status).toBe(200);
    expect(ranks((await getTags()).data)).toEqual(['1', '2', '4', '3']);
  });

  it('refuses a row that does not exist (or a deleted junction)', async () => {
    const tagged = await reorder('/tags/reorder', 'Tag', '99', '1');
    expect(tagged.status).toBe(400);
    expect(tagged.json).toEqual(
      oneError(
        400,
        CODES.doesNotExist,
        'Invalid pk "99" - object does not exist.',
        '/data/attributes/top'
      )
    );
    expect((await send('DELETE', '/tags_entries/2')).status).toBe(200);
    const untagged = await reorder(
      '/tags_entries/reorder',
      'TagTextEntryThroughModel',
      '2',
      '1'
    );
    expect(untagged.status).toBe(400);
  });
});

describe('PATCH /entries/:id', () => {
  it('edits the entry with a new revision, which the entries then list', async () => {
    const before = await getEntries();
    const {status, json} = await send(
      'PATCH',
      '/entries/1',
      editEntry('1', {subject: ' edited ', body: 'edited body'})
    );
    expect(status).toBe(200);
    const {data, included} = textEntryDocumentSchema.parse(json);
    expect(data).toEqual({
      ...entryOf(before, '1'),
      attributes: {
        ...entryOf(before, '1').attributes,
        subject: 'edited',
        body: 'edited body',
        date_updated: data.attributes.date_updated,
      },
    });
    expect(
      data.attributes.date_updated >
        latest(before.data.map(entry => entry.attributes.date_updated))
    ).toBe(true);
    // Its junctions, their tags and its owner, in the API's order.
    expect(identifiers(included)).toEqual([
      'Tag:1',
      'TagTextEntryThroughModel:1',
      'User:1',
    ]);
    expect(entryOf(await getEntries(), '1')).toEqual(data);
  });

  it("advances the revisions of the entry's tags, and only theirs", async () => {
    const before = await getTags();
    await send('PATCH', '/entries/1', editEntry('1', {body: 'edited'}));
    const after = await getTags();
    // Entry 1 is in tag 1 only.
    expect(
      tagOf(after, '1').attributes.date_updated >
        latest(before.data.map(tag => tag.attributes.date_updated))
    ).toBe(true);
    for (const id of ['2', '3', '4']) {
      expect(tagOf(after, id)).toEqual(tagOf(before, id));
    }
  });

  it("changes the entry's kind, and keeps it when none is sent", async () => {
    const kindOf = async (attributes: Parameters<typeof editEntry>[1]) => {
      const {json} = await send(
        'PATCH',
        '/entries/2',
        editEntry('2', attributes)
      );
      return textEntryDocumentSchema.parse(json).data.attributes.kind;
    };
    expect(await kindOf({kind: 'shortcut'})).toBe('shortcut');
    expect(await kindOf({body: 'ctrl + b'})).toBe('shortcut');
    expect(await kindOf({kind: 'snippet'})).toBe('snippet');
  });

  it('leaves out the attributes not sent', async () => {
    const {json} = await send(
      'PATCH',
      '/entries/2',
      editEntry('2', {body: 'only the body'})
    );
    const {attributes} = textEntryDocumentSchema.parse(json).data;
    expect(attributes.subject).toBe('test-entry-2-subject');
    expect(attributes.body).toBe('only the body');
  });

  it('reports an invalid attribute', async () => {
    const {status, json} = await send('PATCH', '/entries/1', {
      data: {type: 'TextEntry', id: '1', attributes: {subject: '   '}},
    });
    expect(status).toBe(400);
    expect(json).toEqual(
      oneError(
        400,
        CODES.blank,
        'This field may not be blank.',
        '/data/attributes/subject'
      )
    );
  });

  it('answers an unknown entry with a 404', async () => {
    const {status, json} = await send(
      'PATCH',
      '/entries/99',
      editEntry('99', {subject: 'x'})
    );
    expect(status).toBe(404);
    expect(json).toEqual(
      oneError(404, CODES.notFound, 'No TextEntry matches the given query.')
    );
  });
});
