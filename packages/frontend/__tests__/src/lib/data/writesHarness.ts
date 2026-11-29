import {beforeEach, vi} from 'vitest';
import {entriesOfTag} from '../../../../src/lib/data/queries';
import {syncSession} from '../../../../src/lib/sync/session';
import {recordRequests, serveMockApi} from '../../../util/msw';
import {signIn, TEST_USER} from '../../../util/signIn';

export function setupWriteTests(): void {
  serveMockApi({onUnhandledFrame: 'error'});
  beforeEach(() => {
    signIn();
    // The mock API announces each request; a flush that fails warns.
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
}

export const session = () => syncSession(TEST_USER);
export const db = () => session().db;
export const queued = () => db().outbox.count();
export const tagRow = (id: string) => db().tags.get([TEST_USER, id]);
export const entryRow = (id: string) => db().entries.get([TEST_USER, id]);
export const junctionRow = (id: string) => db().junctions.get([TEST_USER, id]);

/** The ids of tag `tagId`'s entries the database holds. */
export const inTag = async (tagId: string) =>
  (await entriesOfTag(session(), tagId)).map(({entry}) => entry.id).sort();

/** The writes sent from now on, as `METHOD path`. */
export const sent = () =>
  recordRequests(({method}, path) =>
    method === 'GET' ? undefined : `${method} ${path}`
  );
