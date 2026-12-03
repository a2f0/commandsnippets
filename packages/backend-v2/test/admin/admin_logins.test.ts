import {eq} from 'drizzle-orm';
import {beforeEach, describe, expect, it} from 'vitest';
import {logins, type User, users} from '../../src/db/schema';
import {recordLogin} from '../../src/services/users';
import {
  type ApiClient,
  clientFor,
  db,
  json,
  staffClient,
  TEST_SIGN_IN,
  userFactory,
} from '../helpers';

// v2: the admin API's logins (/api/v1/admin/logins) and the origin of each
// account (its registration_ip and registration_country).
describe('AdminApi logins', () => {
  let staff: User;
  let client: ApiClient;

  beforeEach(async () => {
    ({staff, client} = await staffClient());
  });

  const usernames = (body: {data: {attributes: {username: string}}[]}) =>
    body.data.map(login => login.attributes.username);

  it('lists every login newest first, with its user', async () => {
    const alice = await userFactory({username: 'alice'}, {examples: false});
    await recordLogin(db(), alice.id, {
      provider: 'google',
      ip: '203.0.113.7',
      country: 'NZ',
      user_agent: 'Firefox',
    });

    const response = await client.get('/api/v1/admin/logins');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(
      'application/vnd.api+json'
    );
    const body = await json(response);
    expect(body.meta.pagination).toEqual({page: 1, pages: 1, count: 3});
    expect(usernames(body)).toEqual(['alice', 'alice', 'staff']);
    const [login] = await db()
      .select()
      .from(logins)
      .where(eq(logins.signup, false));
    expect(body.data[0]).toEqual({
      type: 'AdminLogin',
      id: String(login?.id),
      attributes: {
        created: expect.any(String),
        provider: 'google',
        signup: false,
        ip: '203.0.113.7',
        country: 'NZ',
        user_agent: 'Firefox',
        user_id: String(alice.id),
        username: 'alice',
      },
    });
    expect(body.data[1].attributes).toMatchObject({
      provider: TEST_SIGN_IN.provider,
      signup: true,
      ip: null,
      country: null,
      user_agent: null,
    });
  });

  it('filters by user and pages; refuses what it cannot', async () => {
    const alice = await userFactory({username: 'alice'}, {examples: false});
    for (let n = 0; n < 2; n++) {
      await recordLogin(db(), alice.id, TEST_SIGN_IN);
    }

    const filtered = await json(
      await client.get(`/api/v1/admin/logins?filter[user_id]=${alice.id}`)
    );
    expect(filtered.meta.pagination.count).toBe(3);
    expect(new Set(usernames(filtered))).toEqual(new Set(['alice']));

    const paged = await json(
      await client.get('/api/v1/admin/logins?page[size]=2&page[number]=2')
    );
    expect(paged.meta.pagination).toEqual({page: 2, pages: 2, count: 4});
    // Each account's signup, the oldest logins.
    expect(usernames(paged)).toEqual(['alice', 'staff']);
    expect(
      paged.data.map(
        (login: {attributes: {signup: boolean}}) => login.attributes.signup
      )
    ).toEqual([true, true]);

    const none = await json(
      await client.get(`/api/v1/admin/logins?filter[user_id]=${staff.id + 99}`)
    );
    expect(none.data).toEqual([]);

    for (const query of [
      'filter[user_id]=abc',
      'filter[search]=alice',
      'filter[ip]=1.2.3.4',
      'sort=created',
      'include=user',
      'page[after]=2024-01-01,1',
    ]) {
      expect((await client.get(`/api/v1/admin/logins?${query}`)).status).toBe(
        400
      );
    }
  });

  it("drops a deleted account's logins", async () => {
    const gone = await userFactory({username: 'gone'}, {examples: false});
    await recordLogin(db(), gone.id, TEST_SIGN_IN);
    await db().delete(users).where(eq(users.id, gone.id));

    const body = await json(await client.get('/api/v1/admin/logins'));
    expect(usernames(body)).toEqual(['staff']);
  });

  it("shows each account's origin, and only to staff", async () => {
    const located = await userFactory({username: 'located'}, {examples: false});
    await db()
      .update(users)
      .set({registration_ip: '2001:db8::1', registration_country: 'US'})
      .where(eq(users.id, located.id));

    const one = await json(
      await client.get(`/api/v1/admin/users/${located.id}`)
    );
    expect(one.data.attributes).toMatchObject({
      registration_ip: '2001:db8::1',
      registration_country: 'US',
    });

    // The user's own view of their account shows neither.
    const own = await json(
      await (await clientFor(located)).get('/api/v1/user/')
    );
    expect(own.data.attributes).not.toHaveProperty('registration_ip');
    expect(own.data.attributes).not.toHaveProperty('registration_country');
  });
});
