import {reorderAttributesSchema} from '@commandsnippets/api-shared';
import {and, eq, type SQL, sql} from 'drizzle-orm';
import type {Context} from 'hono';
import {requireUser} from '../auth/permissions';
import type {Db} from '../db/client';
import {isUniqueViolation} from '../db/errors';
import {clientWrites, type User} from '../db/schema';
import type {AppEnv} from '../env';
import {now} from '../lib/clock';
import {permissionDenied, validationError} from '../lib/errors';
import {parseResource} from '../lib/jsonapi/request';
import {OrderedModel, type OrderedRow, type OrderedSpec} from '../lib/ordered';
import {eachField} from '../lib/validate';
import {clientWriteId, retryWrite} from './lww';
import {nextRevision, type RevisedResource} from './owned';
import {existingRows} from './related';

/** The resource and its ordering (whose owner/touch the move honors). */
type ReorderOptions = RevisedResource & OrderedSpec;

/** Validate `{top, bottom}`, load both live rows, and verify owner and scope. */
async function loadReorderPair(
  db: Db,
  user: User,
  options: ReorderOptions,
  attributes: Record<string, unknown>
): Promise<{top: OrderedRow; bottom: OrderedRow}> {
  // PrimaryKeyRelatedField validation for `top` and `bottom`: the pks'
  // format (api-shared's `reorderAttributesSchema`), then that they exist.
  const pointer = '/data/attributes';
  const {top, bottom} = await existingRows(
    db,
    pointer,
    eachField(reorderAttributesSchema, attributes, pointer).map(field =>
      'error' in field
        ? field
        : {
            name: field.name,
            pk: field.value,
            query: db
              .select({
                id: sql<number>`${options.id}`.as('id'),
                order: sql<number>`${options.order}`.as('order'),
                // Named apart: the same column twice (a tag's scope is its
                // user) would come back from the batch as one.
                owner: sql<number>`${options.userId}`.as('owner'),
                scope: sql<number>`${options.scope}`.as('scope'),
              })
              .from(options.table)
              // A row out of the order (a deleted junction) does not exist
              // here.
              .where(and(eq(options.id, Number(field.value)), options.ranked))
              .limit(1),
          }
    )
  );
  if (top.owner !== user.id || bottom.owner !== user.id) {
    throw permissionDenied();
  }
  if (top.scope !== bottom.scope) {
    throw validationError('top and bottom must share the same ordering scope.');
  }
  return {top, bottom};
}

/**
 * Make a client-named reorder once: a retry after a lost answer never moves
 * the row again, over a move made since (another device's). Recorded in the
 * transaction that makes it (with its move, or, in place already, with seeing
 * so); a concurrent attempt's record fails with a unique violation and rolls
 * back that attempt.
 */
async function reorderWithWriteId(
  c: Context<AppEnv>,
  user: User,
  options: ReorderOptions,
  {top, bottom, writeId}: {top: OrderedRow; bottom: OrderedRow; writeId: string}
): Promise<Response> {
  const db = c.get('db');
  const model = new OrderedModel(db, options);
  const applied = async () =>
    (
      await db
        .select({id: clientWrites.write_id})
        .from(clientWrites)
        .where(
          and(
            eq(clientWrites.user_id, user.id),
            eq(clientWrites.write_id, writeId)
          )
        )
        .limit(1)
    ).length > 0;
  const timestamp = now();
  const recordWhere = (condition: SQL) =>
    sql`INSERT INTO sync_clientwrite (user_id, write_id, made, date_created)
      SELECT ${user.id}, ${writeId}, ${timestamp}, ${timestamp}
      WHERE ${condition}`;
  return retryWrite(
    await applied(),
    applied,
    async isApplied => {
      if (isApplied) {
        return c.body(null, 200);
      }
      try {
        const inPlace = await db.run(
          recordWhere(model.directlyAbove(top, bottom))
        );
        if (inPlace.meta.changes > 0) {
          return c.body(null, 200);
        }
        await model.above(
          top,
          bottom,
          nextRevision(options, user.id),
          recordWhere(sql`changes() > 0`)
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          return c.body(null, 200);
        }
        throw error;
      }
      // Nothing moved (in place by then): recorded as such next.
      return undefined;
    },
    'ordering'
  );
}

/**
 * POST .../reorder with `{top, bottom}` attributes: move `top` directly above
 * `bottom` (django-ordered-model's `top.above(bottom)`). Both must belong to
 * the requesting user.
 */
export async function reorder(
  c: Context<AppEnv>,
  options: ReorderOptions
): Promise<Response> {
  const user = requireUser(c);
  const db = c.get('db');
  const {attributes} = await parseResource(c.req.raw, {type: options.type});
  const {top, bottom} = await loadReorderPair(db, user, options, attributes);
  const writeId = clientWriteId(c);
  if (writeId === undefined) {
    // Every row the move touches gets the requester's next revision
    // (lib/revision).
    const model = new OrderedModel(db, options);
    await model.above(top, bottom, nextRevision(options, user.id));
    return c.body(null, 200);
  }
  return reorderWithWriteId(c, user, options, {top, bottom, writeId});
}
