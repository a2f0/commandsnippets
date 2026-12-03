import {asc, eq} from 'drizzle-orm';
import {describe, expect, it} from 'vitest';
import {
  requestOrigin,
  USER_AGENT_MAX_LENGTH,
} from '../../src/auth/requestOrigin';
import {logins, users} from '../../src/db/schema';
import {
  appRequest,
  db,
  refreshUser,
  userByUsername,
  userFactory,
} from '../helpers';
import {
  GOOGLE_TOKEN_URL,
  githubPayload,
  githubRoutes,
  googlePayload,
  googleRoutes,
  mockFetch,
} from '../support/auth';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';

/**
 * A login as Cloudflare delivers it: the client's address in
 * `CF-Connecting-IP` and its country in `request.cf`.
 */
function loginRequest(
  path: string,
  body: unknown,
  {
    headers = {},
    cf,
  }: {headers?: Record<string, string>; cf?: Record<string, unknown>} = {}
): Promise<Response> {
  return appRequest(path, {
    method: 'POST',
    headers: {'Content-Type': 'application/vnd.api+json', ...headers},
    body: JSON.stringify(body),
    ...(cf === undefined ? {} : {cf}),
  });
}

const loginsOf = (userId: number) =>
  db()
    .select()
    .from(logins)
    .where(eq(logins.user_id, userId))
    .orderBy(asc(logins.id));

// v2: every login is recorded with where it came from (users_login), and an
// account keeps where its first login, which made it, came from.
describe('LoginActivity', () => {
  it("records a new account's signup and keeps its origin", async () => {
    mockFetch(githubRoutes('newbie', 'newbie@example.com'));
    const response = await loginRequest(
      '/api/v1/github-login/',
      githubPayload(),
      {
        headers: {
          'CF-Connecting-IP': '203.0.113.7',
          'User-Agent': CHROME,
          // The client's to write: never read.
          'X-Forwarded-For': '198.51.100.1',
        },
        cf: {country: 'NZ'},
      }
    );
    expect(response.status).toBe(200);

    const user = await userByUsername('newbie');
    expect(user).toMatchObject({
      registration_ip: '203.0.113.7',
      registration_country: 'NZ',
    });
    expect(await loginsOf(user?.id as number)).toEqual([
      {
        id: expect.any(Number),
        user_id: user?.id,
        created: user?.date_joined,
        provider: 'github',
        signup: true,
        ip: '203.0.113.7',
        country: 'NZ',
        user_agent: CHROME,
      },
    ]);
  });

  it("records a returning user's login, keeping the account's origin", async () => {
    const user = await userFactory(
      {username: 'back', email: 'back@example.com'},
      {examples: false}
    );
    mockFetch(googleRoutes('back@example.com'));
    const response = await loginRequest(
      '/api/v1/google-login/',
      googlePayload(),
      {
        headers: {'CF-Connecting-IP': '2001:db8::1', 'User-Agent': CHROME},
        cf: {country: 'US'},
      }
    );
    expect(response.status).toBe(200);

    const after = await refreshUser(user.id);
    // The factory's account showed no origin, and a later login adds none.
    expect(after).toMatchObject({
      registration_ip: null,
      registration_country: null,
      login_count: 2,
    });
    const [signup, login] = await loginsOf(user.id);
    expect(signup).toMatchObject({signup: true, provider: 'github', ip: null});
    expect(login).toEqual({
      id: expect.any(Number),
      user_id: user.id,
      created: after?.last_login,
      provider: 'google',
      signup: false,
      ip: '2001:db8::1',
      country: 'US',
      user_agent: CHROME,
    });
  });

  it('records nulls for what the request did not show', async () => {
    mockFetch(googleRoutes('bare@example.com'));
    const response = await loginRequest(
      '/api/v1/google-login/',
      googlePayload()
    );
    expect(response.status).toBe(200);

    const user = await userByUsername('bare');
    expect(user).toMatchObject({
      registration_ip: null,
      registration_country: null,
    });
    expect(await loginsOf(user?.id as number)).toMatchObject([
      {provider: 'google', signup: true, ip: null, country: null},
    ]);
  });

  it('records nothing for a deactivated account or a failed login', async () => {
    const user = await userFactory(
      {username: 'locked', email: 'locked@example.com'},
      {examples: false}
    );
    await db()
      .update(users)
      .set({is_active: false})
      .where(eq(users.id, user.id));
    mockFetch(googleRoutes('locked@example.com'));
    const refused = await loginRequest(
      '/api/v1/google-login/',
      googlePayload(),
      {headers: {'CF-Connecting-IP': '203.0.113.9'}}
    );
    expect(refused.status).toBe(403);

    mockFetch([{method: 'POST', url: GOOGLE_TOKEN_URL, status: 400, body: {}}]);
    const failed = await loginRequest(
      '/api/v1/google-login/',
      googlePayload(),
      {headers: {'CF-Connecting-IP': '203.0.113.9'}}
    );
    expect(failed.status).toBe(401);

    // Only the factory's signup.
    expect(await db().select().from(logins)).toMatchObject([
      {user_id: user.id, signup: true},
    ]);
  });

  it('goes with the account', async () => {
    const user = await userFactory({}, {examples: false});
    await db().delete(users).where(eq(users.id, user.id));
    expect(await db().select().from(logins)).toEqual([]);
  });
});

describe('requestOrigin', () => {
  const request = (
    headers: Record<string, string>,
    cf?: Record<string, unknown>
  ) =>
    new Request('http://localhost/', {
      headers,
      ...(cf === undefined ? {} : {cf}),
    });

  it('reads the address, country and browser', () => {
    expect(
      requestOrigin(
        request(
          {'CF-Connecting-IP': ' 192.0.2.1 ', 'User-Agent': ' curl/8.0 '},
          {country: 'T1'}
        )
      )
    ).toEqual({ip: '192.0.2.1', country: 'T1', user_agent: 'curl/8.0'});
  });

  it('ignores what is not an address or a country', () => {
    for (const ip of ['', 'localhost', '1.2.3.4; DROP', 'a'.repeat(46)]) {
      expect(requestOrigin(request({'CF-Connecting-IP': ip})).ip).toBeNull();
    }
    for (const country of ['nz', 'NZL', 7, null]) {
      expect(requestOrigin(request({}, {country})).country).toBeNull();
    }
    expect(requestOrigin(request({}, {})).country).toBeNull();
    expect(requestOrigin(request({'User-Agent': '  '})).user_agent).toBeNull();
  });

  it('cuts a long User-Agent to the column', () => {
    const userAgent = `${'a'.repeat(USER_AGENT_MAX_LENGTH)}tail`;
    expect(requestOrigin(request({'User-Agent': userAgent})).user_agent).toBe(
      'a'.repeat(USER_AGENT_MAX_LENGTH)
    );
  });
});
