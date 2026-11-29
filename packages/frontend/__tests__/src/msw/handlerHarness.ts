import {
  backupSchema,
  DATA_VERSION_HEADER,
  type IncludedResource,
  restoreResultSchema,
  type TagListDocument,
  type TagUpdateDocument,
  type TextEntryListDocument,
  type TextEntryUpdateDocument,
  tagListDocumentSchema,
  textEntryListDocumentSchema,
} from '@commandsnippets/api-shared';
import invariant from 'invariant';
import {beforeEach} from 'vitest';
import {setRuntimeEntriesOverride} from '../../../src/msw/handlers';
import {JSON_API} from '../../util/documents';
import {API, serveMockApi} from '../../util/msw';

/**
 * The data version the writes `send` makes name (`X-Data-Version`), as the
 * app's name the one their copy of the data is of: the first, until a
 * restore or a switch makes another active (or none, `undefined`).
 */
let named: number | undefined;

export function setupHandlerTests(): void {
  serveMockApi({onUnhandledFrame: 'error'});
  beforeEach(() => {
    // The mock API's own entries, not the unit tests' (`resetMockApi`).
    setRuntimeEntriesOverride(null);
    named = 1;
  });
}

export function setNamedVersion(version: number | undefined): void {
  named = version;
}

export async function send(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  headers: Record<string, string> = JSON_API
) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(method === 'GET' || named === undefined
        ? {}
        : {[DATA_VERSION_HEADER]: String(named)}),
      ...(body === undefined ? {} : headers),
    },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  const text = await response.text();
  return {status: response.status, json: text === '' ? null : JSON.parse(text)};
}

export const getTags = async (): Promise<TagListDocument> =>
  tagListDocumentSchema.parse((await send('GET', '/tags')).json);
export const getEntries = async (): Promise<TextEntryListDocument> =>
  textEntryListDocumentSchema.parse((await send('GET', '/entries')).json);
export const getBackup = async () =>
  backupSchema.parse((await send('GET', '/user/backup')).json);

export const restoreBackup = async (body: unknown) => {
  const sent = await send('POST', '/user/restore', body, {
    'Content-Type': 'application/json',
  });
  if (sent.status === 200) {
    named = restoreResultSchema.parse(sent.json).data_version;
  }
  return sent;
};

export const tagOf = (document: TagListDocument, id: string) => {
  const tag = document.data.find(candidate => candidate.id === id);
  invariant(tag, `tag ${id} is listed`);
  return tag;
};
export const entryOf = (document: TextEntryListDocument, id: string) => {
  const entry = document.data.find(candidate => candidate.id === id);
  invariant(entry, `entry ${id} is listed`);
  return entry;
};
export const junctionIds = (document: {
  included?: IncludedResource[] | undefined;
}) =>
  (document.included ?? [])
    .filter(resource => resource.type === 'TagTextEntryThroughModel')
    .map(({id}) => id);
export const latest = (timestamps: string[]) => timestamps.sort().at(-1) ?? '';
export const identifiers = (resources: IncludedResource[] = []) =>
  resources.map(({type, id}) => `${type}:${id}`);

export const renameTag = (id: string, name: string): TagUpdateDocument => ({
  data: {type: 'Tag', id, attributes: {name}},
});
export const editEntry = (
  id: string,
  attributes: NonNullable<TextEntryUpdateDocument['data']['attributes']>
): TextEntryUpdateDocument => ({data: {type: 'TextEntry', id, attributes}});

/** An error document of one error. */
export const oneError = (
  status: number,
  code: string,
  detail: string,
  pointer = '/data'
) => ({errors: [{detail, status: String(status), source: {pointer}, code}]});
