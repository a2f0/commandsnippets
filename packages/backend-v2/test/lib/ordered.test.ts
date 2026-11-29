import {sql} from 'drizzle-orm';
import {describe, expect, it, vi} from 'vitest';
import {now} from '../../src/lib/clock';
import {OrderedModel, type OrderedRow} from '../../src/lib/ordered';
import {tagOrdering} from '../../src/resources/orderings';
import {db, refreshTag, setUpBase, tagFactory} from '../helpers';
import {apiErrorOf} from '../support/errors';

const row = (tag: {
  id: number;
  order: number;
  user_id: number;
}): OrderedRow => ({
  id: tag.id,
  order: tag.order,
  scope: tag.user_id,
});

// v2: src/lib/ordered.ts, the django-ordered-model port.
describe('OrderedModel', () => {
  const model = () => new OrderedModel(db(), tagOrdering);

  it('nextOrderSql is 0 for an empty scope and max + 1 otherwise', async () => {
    const {user1} = await setUpBase();
    const nextOrder = async (scope: number) =>
      (
        await db().get<{rank: number}>(
          sql`SELECT ${model().nextOrderSql(scope)} AS rank`
        )
      ).rank;
    expect(await nextOrder(999999)).toBe(0);
    // Example tags are ranked 1 and 2.
    expect(await nextOrder(user1.id)).toBe(3);
  });

  it('above is a no-op for rows with the same rank', async () => {
    const {user1} = await setUpBase();
    const a = await tagFactory({user: user1, order: 5});
    const b = await tagFactory({user: user1, order: 5});
    await model().above(row(a), row(b), now());
    expect(await refreshTag(a.id)).toEqual(a);
    expect(await refreshTag(b.id)).toEqual(b);
  });

  it('to() refuses to move a row whose rank changed since it was read', async () => {
    const {user1} = await setUpBase();
    const a = await tagFactory({user: user1, order: 10});
    const b = await tagFactory({user: user1, order: 11});
    const stale = {...row(a), order: 3};
    expect(await model().to(stale, 11, now())).toBe(false);
    expect(await refreshTag(a.id)).toEqual(a);
    expect(await refreshTag(b.id)).toEqual(b);
    // With the real rank it applies.
    expect(await model().to(row(a), 11, now())).toBe(true);
    expect((await refreshTag(a.id))?.order).toBe(11);
    expect((await refreshTag(b.id))?.order).toBe(10);
    // Moving to the current rank is a successful no-op.
    expect(await model().to({...row(b), order: 10}, 10, now())).toBe(true);
  });

  it('retries with fresh ranks when a concurrent move interferes', async () => {
    const {user1} = await setUpBase();
    const a = await tagFactory({user: user1, name: 'a', order: 10});
    const b = await tagFactory({user: user1, name: 'b', order: 11});
    // `a` is read with a stale rank; the first attempt fails, the retry
    // re-reads both rows and succeeds.
    await model().above({...row(b), order: 20}, row(a), now());
    expect((await refreshTag(b.id))?.order).toBe(10);
    expect((await refreshTag(a.id))?.order).toBe(11);
  });

  it('gives up with a 409 after repeated interference', async () => {
    const {user1} = await setUpBase();
    const a = await tagFactory({user: user1, order: 10});
    const b = await tagFactory({user: user1, order: 11});
    vi.spyOn(OrderedModel.prototype, 'to').mockResolvedValue(false);
    const error = await apiErrorOf(() => model().above(row(b), row(a), now()));
    expect(error.status).toBe(409);
  });

  it('404s when a moved row disappears', async () => {
    const {user1} = await setUpBase();
    const a = await tagFactory({user: user1, order: 10});
    const ghost = {id: 999999, order: 20, scope: user1.id};
    const error = await apiErrorOf(() => model().above(ghost, row(a), now()));
    expect(error.status).toBe(404);
  });

  it('refuses to order rows from different scopes', async () => {
    const {user1, user2} = await setUpBase();
    const a = await tagFactory({user: user1, order: 10});
    const b = await tagFactory({user: user2, order: 11});
    await expect(model().above(row(a), row(b), now())).rejects.toThrow(
      'Cannot order rows from different scopes'
    );
  });
});
