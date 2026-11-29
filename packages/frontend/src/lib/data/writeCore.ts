/**
 * Shared primitives for local-first IndexedDB writes (`writes.ts`): schema
 * validation, read-only guards, Web Lock + transaction + outbox enqueueing,
 * single-row patching, and optimistic rank calculations.
 */
import {Dexie, type Table} from 'dexie';
import type * as z from 'zod/mini';
import {UserMismatchError} from '../api/errors';
import type {QueuedWrite, RowKey, Stored} from '../db/database';
import {timed} from '../metrics/timings';
import {leaveForeignSession} from '../state/appState';
import {AccountChangedError} from '../sync/accountBinding';
import {nextMade} from '../sync/made';
import {enqueue} from '../sync/outbox';
import {type SyncSession, withDataLock} from '../sync/session';
import {SyncUserError} from '../sync/sync';
import {rowNamed, tagJunctions} from './queries';
import {
  assertWriteIdentity,
  captureWriteIdentity,
  type WriteIdentity,
} from './writeIdentity';

/**
 * A write the API would refuse (a blank or too long field, a tag name the
 * user has), never made: nothing is stored or queued, and the editor that
 * made it keeps it, to be fixed. Writes are checked here, as the API checks
 * them, because a queued write the API refuses is dropped.
 */
export class InvalidWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidWriteError';
  }
}

/** `fields` as the API's schema reads them, or InvalidWriteError. */
export function checked<S extends z.ZodMiniType>(
  schema: S,
  fields: Record<string, unknown>
): z.output<S> {
  const result = schema.safeParse(fields);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw new InvalidWriteError(
      `${issue?.path.join('.') ?? 'fields'}: ${issue?.message ?? 'invalid'}`
    );
  }
  return result.data;
}

/** A write to another user's data (a read-only session), never made. */
export class ReadOnlyError extends Error {
  constructor(owner: string) {
    super(`${owner}'s data is read-only here: not written`);
    this.name = 'ReadOnlyError';
  }
}

/** Refuse any write in a read-only session, before it reads or writes. */
export function refuseReadOnly(session: SyncSession): void {
  if (session.readOnly) {
    throw new ReadOnlyError(session.owner);
  }
}

/**
 * A flush that failed: it is tried again later (on the next write, sync or
 * coming back online). When the API answers as another user (another tab
 * signed in as someone else), this tab leaves the session; when the user
 * signed out meanwhile, there is nothing left to send.
 */
export function flushFailed(session: SyncSession, error: unknown): void {
  if (error instanceof UserMismatchError || error instanceof SyncUserError) {
    void leaveForeignSession(session.username);
    return;
  }
  // Signed out meanwhile: the database (and its queue) is gone; or bound to
  // another account, whose queue it is now.
  if (
    error instanceof AccountChangedError ||
    (error instanceof Error && error.name === Dexie.errnames.DatabaseClosed)
  ) {
    return;
  }
  console.warn('WARNING: queued writes not sent yet:', error);
}

/** Send the queued writes, not waited for. */
function flushSoon(session: SyncSession): void {
  session.sync.flush().catch((error: unknown) => flushFailed(session, error));
}

/**
 * Make a write: `change` changes the database and returns the writes to
 * queue with its result, all in one transaction, which also gives them
 * their time (`nextMade`: after every write queued before, in any tab);
 * then the queue is flushed.
 */
export async function write<T>(
  session: SyncSession,
  change: () => Promise<{writes: QueuedWrite[]; result: T}>,
  identity?: WriteIdentity
): Promise<T> {
  refuseReadOnly(session);
  const {db, owner} = session;
  // The lifecycle lock can already be held by an account replacement. Capture
  // before joining its queue, then recheck atomically before changing any row.
  const captured = identity ?? (await captureWriteIdentity(session));
  // Never while a sign-out (in any tab) decides whether to delete the data.
  const result = await timed('idb', 'write', () =>
    withDataLock(db.name, 'shared', () =>
      db.transaction(
        'rw',
        [db.tags, db.entries, db.junctions, db.outbox, db.cursors],
        async () => {
          await assertWriteIdentity(session, captured);
          const {writes, result} = await change();
          const made = await nextMade(db, owner);
          for (const queued of writes) {
            await enqueue(db, owner, queued, made);
          }
          return result;
        }
      )
    )
  );
  flushSoon(session);
  return result;
}

/**
 * Write the row `id` names in `table` (see `rowNamed`) with the attributes
 * `patch` gives it, queueing the write `queued` makes of the row's id: the
 * row as written, or null when there is no such row (nothing is written).
 */
export async function patchRow<R extends {id: string; attributes: object}>(
  session: SyncSession,
  table: Table<Stored<R>, RowKey>,
  id: string,
  patch: (attributes: R['attributes']) => Partial<R['attributes']>,
  queued: (id: string) => QueuedWrite,
  identity?: WriteIdentity
): Promise<Stored<R> | null> {
  return write<Stored<R> | null>(
    session,
    async () => {
      const row = await rowNamed(table, session.owner, id);
      if (row === undefined) {
        return {writes: [], result: null};
      }
      const patched = {
        ...row,
        attributes: {...row.attributes, ...patch(row.attributes)},
      };
      await table.put(patched);
      return {writes: [queued(row.id)], result: patched};
    },
    identity
  );
}

/** The owner's user id, for a row made here (a stored row's, if any). */
export async function ownerIdOf(session: SyncSession): Promise<string> {
  const {db, owner} = session;
  const row =
    (await db.tags.where('owner').equals(owner).first()) ??
    (await db.entries.where('owner').equals(owner).first());
  return row?.relationships.user.data.id ?? '';
}

/** The order after the last of `orders` (the bottom), 0 for none. */
export const bottomOf = (orders: number[]) =>
  orders.length === 0 ? 0 : Math.max(...orders) + 1;

/** The order at the bottom of tag `tagId` (below its junctions not deleted). */
export const bottomOfTag = async (session: SyncSession, tagId: string) =>
  bottomOf(
    (await tagJunctions(session, tagId)).map(other => other.attributes.order)
  );

/**
 * The order that puts a row directly above `bottom` among `ranked` (sorted
 * by order, without the row moved): between `bottom`'s and its upper
 * neighbor's.
 */
export function orderAbove<R extends {id: string; attributes: {order: number}}>(
  ranked: R[],
  bottom: R
): number {
  const index = ranked.findIndex(row => row.id === bottom.id);
  const above = index > 0 ? ranked[index - 1] : undefined;
  return above === undefined
    ? bottom.attributes.order - 1
    : (above.attributes.order + bottom.attributes.order) / 2;
}

export const byOrder = (a: {attributes: {order: number}}, b: typeof a) =>
  a.attributes.order - b.attributes.order;
