import {act, waitFor} from '@testing-library/react';
import invariant from 'invariant';
import {type MockResult, vi} from 'vitest';
import * as appState from '../../src/lib/state/appState';
import * as sessions from '../../src/lib/sync/session';
import * as syncReads from '../../src/lib/sync/sync';
import {mockResult} from './mockResult';
import {TEST_USER} from './signIn';

export type SessionSyncMethod = 'flush' | 'syncAll' | 'syncTag' | 'entryReuses';

const DEFAULT_METHODS: readonly SessionSyncMethod[] = [
  'flush',
  'syncAll',
  'syncTag',
];

type ObservedOperation = {
  mock: {results: readonly MockResult<Promise<unknown>>[]};
};

function spyOnSessions(
  methods: readonly SessionSyncMethod[],
  onMethod: (name: string, operation: ObservedOperation) => void
): void {
  const known = new Set<sessions.SyncSession>();
  const observe = (session: sessions.SyncSession) => {
    if (known.has(session)) return session;
    known.add(session);
    for (const name of methods) {
      onMethod(
        `${session.username}/${session.owner}:${name}`,
        vi.spyOn(session.sync, name)
      );
    }
    return session;
  };
  const own = sessions.syncSession;
  const publicSession = sessions.publicSyncSession;
  vi.spyOn(sessions, 'syncSession').mockImplementation((...args) =>
    observe(own(...args))
  );
  vi.spyOn(sessions, 'publicSyncSession').mockImplementation((...args) =>
    observe(publicSession(...args))
  );
}

/** Scenario-owned reads, including the public view briefly mounted at sign-out. */
export function observeSignOutWork(
  methods: readonly SessionSyncMethod[] = DEFAULT_METHODS
) {
  const observed: ObservedOperation[] = [vi.spyOn(syncReads, 'isTagSynced')];
  spyOnSessions(methods, (_name, operation) => {
    observed.push(operation);
  });
  const joined = new Set<Promise<unknown>>();
  return {
    finish: async (expectedFailures: unknown[] = []) => {
      const failures: unknown[] = [];
      for (;;) {
        const pending = observed
          .flatMap(operation =>
            operation.mock.results.map((_, index) =>
              mockResult<Promise<unknown>>(operation, index)
            )
          )
          .filter(promise => !joined.has(promise));
        if (pending.length === 0) break;
        for (const promise of pending) joined.add(promise);
        await act(async () => {
          // The hooks handle these failures. Require the scenario to name each
          // interruption, and separately assert its original visible diagnostic.
          for (const result of await Promise.allSettled(pending)) {
            if (result.status === 'rejected') failures.push(result.reason);
          }
        });
      }
      expect(failures).toEqual(expectedFailures);
    },
  };
}

/** Observe real session replacements, destination syncs, and named failures. */
export function observePageWork(
  methods: readonly SessionSyncMethod[] = DEFAULT_METHODS
) {
  const observed: {name: string; operation: ObservedOperation}[] = [
    {name: 'isTagSynced', operation: vi.spyOn(syncReads, 'isTagSynced')},
    {name: 'endSyncSession', operation: vi.spyOn(sessions, 'endSyncSession')},
    {
      name: 'leaveForeignSession',
      operation: vi.spyOn(appState, 'leaveForeignSession'),
    },
  ];
  spyOnSessions(methods, (name, operation) => {
    observed.push({name, operation});
  });
  const joined = new Set<Promise<unknown>>();
  return {
    collections: () =>
      observed
        .filter(({name}) => name.endsWith(':syncAll'))
        .flatMap(({name, operation}) => operation.mock.results.map(() => name)),
    finish: async (expectedFailures: unknown[] = []) => {
      const failures: unknown[] = [];
      for (;;) {
        const pending: {name: string; promise: Promise<unknown>}[] = [];
        for (const {name, operation} of observed) {
          for (let index = 0; index < operation.mock.results.length; index++) {
            const promise = mockResult<Promise<unknown>>(operation, index);
            if (!joined.has(promise)) {
              joined.add(promise);
              pending.push({name, promise});
            }
          }
        }
        if (pending.length === 0) break;
        await act(async () => {
          // Keep the original returns; every deliberate failure is asserted
          // by its scenario, never allowed through by a shared error filter.
          const results = await Promise.allSettled(
            pending.map(({promise}) => promise)
          );
          for (const [index, result] of results.entries()) {
            if (result.status === 'rejected') {
              const operation = pending[index];
              invariant(operation, 'the rejected operation was observed');
              failures.push({name: operation.name, reason: result.reason});
            }
          }
        });
      }
      expect(failures).toEqual(expectedFailures);
    },
  };
}

/** Gate `user`'s collection sync across sign-out and assert its interruption. */
export function observePendingSignOut(user = TEST_USER) {
  const session = sessions.syncSession(user);
  const original = session.sync.syncAll.bind(session.sync);
  const gate = Promise.withResolvers<void>();
  const collection = vi
    .spyOn(session.sync, 'syncAll')
    .mockImplementation(async () => {
      await gate.promise;
      return original();
    });
  const work = observeSignOutWork();
  const errors = vi.spyOn(console, 'error');
  return {
    collection,
    work,
    release: () => gate.resolve(),
    finish: async () => {
      gate.resolve();
      const interrupted = expect.objectContaining({
        name: 'DatabaseClosedError',
      });
      await work.finish([interrupted]);
      expect(session.db.hasBeenClosed()).toBe(true);
      expect(errors).toHaveBeenCalledExactlyOnceWith(
        'ERROR: sync failed:',
        interrupted
      );
    },
  };
}

/** Observe a mount-time cookie logout closing `user`'s DB and failing its sync. */
export function observeCookieLogout(user = TEST_USER) {
  const session = sessions.syncSession(user);
  const flush = vi.spyOn(session.sync, 'flush');
  const syncs = vi.spyOn(session.sync, 'syncAll');
  const errors = vi.spyOn(console, 'error');
  return {
    finish: async () => {
      expect(session.db.hasBeenClosed()).toBe(true);
      expect(flush).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(syncs).toHaveBeenCalledTimes(1));
      await act(async () => {
        await expect(mockResult(flush)).rejects.toMatchObject({
          name: 'DatabaseClosedError',
        });
        await expect(mockResult(syncs)).rejects.toMatchObject({
          name: 'DatabaseClosedError',
        });
        await appState.signedOutDataCleanedUp();
      });
      expect(errors).toHaveBeenCalledExactlyOnceWith(
        'ERROR: sync failed:',
        expect.objectContaining({name: 'DatabaseClosedError'})
      );
    },
  };
}
