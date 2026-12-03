import {asc, eq} from 'drizzle-orm';
import {describe, expect, it} from 'vitest';
import {logins, users} from '../../src/db/schema';
import {createUser} from '../../src/services/users';
import {
  ApiClient,
  db,
  raceBeforeStatement,
  TEST_SIGN_IN,
  tokenFor,
} from '../helpers';
import {
  googlePayload,
  googleRoutes,
  mockFetch,
  setCookies,
} from '../support/auth';

describe('concurrent first logins', () => {
  it('two first logins for one email end up with one account', async () => {
    const email = 'google_user@example.com';
    let competitor = 0;
    // Another first login creates the account after this one looked it up,
    // just before this one's INSERT runs.
    const bindings = raceBeforeStatement(
      /^\s*insert into "users_user"/i,
      async () => {
        competitor = (
          await createUser(db(), 'google_user', email, TEST_SIGN_IN)
        ).id;
      }
    );
    mockFetch(googleRoutes(email));
    const response = await new ApiClient(undefined, bindings).post(
      '/api/v1/google-login/',
      googlePayload()
    );
    expect(response.status).toBe(200);

    const accounts = await db()
      .select()
      .from(users)
      .where(eq(users.email, email));
    expect(accounts.map(account => account.id)).toEqual([competitor]);
    // This login was the account's second, recorded beside its signup.
    expect(accounts[0]?.login_count).toBe(2);
    expect(
      await db()
        .select({provider: logins.provider, signup: logins.signup})
        .from(logins)
        .where(eq(logins.user_id, competitor))
        .orderBy(asc(logins.id))
    ).toEqual([
      {provider: TEST_SIGN_IN.provider, signup: true},
      {provider: 'google', signup: false},
    ]);
    expect(setCookies(response)['Authorization']?.value).toBe(
      await tokenFor(competitor)
    );
  });
});
