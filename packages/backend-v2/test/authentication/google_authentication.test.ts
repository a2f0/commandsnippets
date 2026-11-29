import {beforeEach, describe, expect, it} from 'vitest';
import {
  ApiClient,
  json,
  setUpBase,
  userByUsername,
  userFactory,
} from '../helpers';
import {
  expectExistingUserLogin,
  expectNewUserLogin,
  googlePayload,
  googleRoutes,
  type MockRoute,
  mockFetch,
} from '../support/auth';

const payload = googlePayload('valid_code');

// Django origin: backend/tearleads/authentication/tests/test_google_authentication.py
describe('TestGoogleAuthentication', () => {
  beforeEach(async () => {
    await setUpBase();
  });

  it('test_successful_google_login_for_new_user', async () => {
    const calls = mockFetch(
      googleRoutes('user@example.com', 'test_access_token')
    );
    const client = new ApiClient();

    expect(await userByUsername('user')).toBeUndefined();

    const response = await client.post('/api/v1/google-login/', payload);

    await expectNewUserLogin(client, response, 'user');
    // The userinfo call uses the access token from the code exchange.
    expect(calls[1]?.headers.get('Authorization')).toBe(
      'Bearer test_access_token'
    );
  });

  it('test_successful_google_login_for_existing_user', async () => {
    const existingUser = await userFactory({
      username: 'user',
      email: 'user@example.com',
    });
    expect(existingUser.login_count).toBe(1);

    mockFetch(googleRoutes('user@example.com', 'test_access_token'));
    const client = new ApiClient();

    const userBefore = await userByUsername('user');
    expect(userBefore?.id).toBe(existingUser.id);

    const response = await client.post('/api/v1/google-login/', payload);

    await expectExistingUserLogin(client, response, existingUser);
  });
});

// v2: Google web login failure paths.
describe('GoogleLoginFailures', () => {
  const [tokenRoute, userinfoRoute] = googleRoutes('user@example.com') as [
    MockRoute,
    MockRoute,
  ];

  it('returns 400 when Google returns no email', async () => {
    mockFetch([tokenRoute, {...userinfoRoute, body: {id: '12345'}}]);
    const response = await new ApiClient().post(
      '/api/v1/google-login/',
      payload
    );
    expect(response.status).toBe(400);
    expect((await json(response)).errors[0].detail).toBe(
      'No email found in Google user data'
    );
  });

  it('returns 401 when the code exchange fails', async () => {
    mockFetch([{...tokenRoute, status: 400, body: {error: 'invalid_grant'}}]);
    const response = await new ApiClient().post(
      '/api/v1/google-login/',
      payload
    );
    expect(response.status).toBe(401);
    expect(await json(response)).toEqual({errors: []});
  });

  it('returns 401 when userinfo fails', async () => {
    mockFetch([tokenRoute, {...userinfoRoute, status: 401, body: {}}]);
    const response = await new ApiClient().post(
      '/api/v1/google-login/',
      payload
    );
    expect(response.status).toBe(401);
  });

  it.each([
    [
      'a token answer that is not JSON',
      [
        {
          ...tokenRoute,
          body: '<html>busy</html>',
          contentType: 'text/html',
        },
      ],
    ],
    [
      'a token answer without an access token',
      [{...tokenRoute, body: {token_type: 'Bearer'}}],
    ],
    [
      'userinfo that is not JSON',
      [
        tokenRoute,
        {
          ...userinfoRoute,
          body: 'oops',
          contentType: 'text/plain',
        },
      ],
    ],
    [
      'userinfo whose email is not a string',
      [
        tokenRoute,
        {
          ...userinfoRoute,
          body: {email: 42, email_verified: true},
        },
      ],
    ],
  ] satisfies Array<[string, MockRoute[]]>)(
    'returns 401 on %s',
    async (_, routes) => {
      const calls = mockFetch(routes);
      const response = await new ApiClient().post(
        '/api/v1/google-login/',
        payload
      );
      expect(response.status).toBe(401);
      expect(await json(response)).toEqual({errors: []});
      // Nothing is asked of Google with a token it did not give.
      expect(calls.length).toBe(routes.length);
    }
  );

  it('requires a code', async () => {
    const response = await new ApiClient().post('/api/v1/google-login/', {
      data: {type: 'GoogleLogin', attributes: {}},
    });
    expect(response.status).toBe(400);
    expect((await json(response)).errors[0].detail).toBe(
      'This field is required.'
    );
  });
});
