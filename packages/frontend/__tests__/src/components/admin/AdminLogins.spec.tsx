import {type AdminLogin, CODES} from '@commandsnippets/api-shared';
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import invariant from 'invariant';
import {HttpResponse, http} from 'msw/http';

import {
  errorDocument,
  listDocument,
  pagination,
} from '../../../../src/msw/documents';
import {assignLoggedInCookie} from '../../../util/assignLoggedInCookie';
import {API, recordRequests, serveMockApi, server} from '../../../util/msw';
import {signIn} from '../../../util/signIn';
import {renderAppAt} from '../../../util/TestAppRouter';

// The Logins tab of /admin, over the mock API's logins (src/msw/fixtures.ts):
// Alice's signup and a later login, and one of the test user's.
serveMockApi();

beforeAll(async () => {
  // The route loads the page's module when first shown (React.lazy).
  await import('../../../../src/pages/AdminPage');
});

/** The query of each `GET /admin/logins`. */
let loginRequests: URLSearchParams[];

beforeEach(() => {
  signIn();
  assignLoggedInCookie();
  loginRequests = recordRequests(({method, url}, path) =>
    method === 'GET' && path === '/api/v1/admin/logins'
      ? new URL(url).searchParams
      : undefined
  );
});

const loginsTable = () => screen.findByRole('table', {name: 'Logins'});

/** The text of each row of the logins table, cell by cell. */
async function loginRows(): Promise<string[][]> {
  const table = await loginsTable();
  const rows = within(table).getAllByRole('row').slice(1);
  return rows.map(row =>
    within(row)
      .getAllByRole('cell')
      .map(cell => cell.textContent ?? '')
  );
}

/** One of `count` logins of alice's, numbered from the newest. */
const aliceLogin = (n: number): AdminLogin => ({
  type: 'AdminLogin',
  id: String(100 - n),
  attributes: {
    created: `2026-09-${String(28 - (n % 28)).padStart(2, '0')}T00:00:00.000000`,
    provider: 'github',
    signup: false,
    ip: `198.51.100.${n}`,
    country: 'NZ',
    user_agent: null,
    user_id: '7',
    username: 'alice',
  },
});

/**
 * `GET /admin/logins` in pages of `count` logins, as the API answers it: a
 * page past the last is a 404, as is any page once `gone` says it is.
 */
function pagedLogins(count: number, gone: (page: number) => boolean) {
  const logins = Array.from({length: count}, (_, n) => aliceLogin(n));
  server.use(
    http.get(`${API}/admin/logins`, ({request}) => {
      const params = new URL(request.url).searchParams;
      const size = Number(params.get('page[size]'));
      const number = Number(params.get('page[number]'));
      const pages = Math.max(1, Math.ceil(count / size));
      if (number > pages || gone(number)) {
        return HttpResponse.json(
          errorDocument(404, CODES.notFound, 'Invalid page.'),
          {status: 404}
        );
      }
      return HttpResponse.json({
        ...pagination(request.url, number, pages, count),
        data: logins.slice((number - 1) * size, number * size),
      });
    })
  );
}

async function openAdmin() {
  await renderAppAt('/admin', {act: true});
  await screen.findByRole('table', {name: 'Users'});
}

describe('AdminLogins', () => {
  it("lists everyone's logins, newest first, with where each came from", async () => {
    await openAdmin();
    fireEvent.click(screen.getByRole('tab', {name: 'Logins'}));

    await waitFor(async () => expect(await loginRows()).toHaveLength(3));
    const [latest, unknown, signup] = await loginRows();
    expect(latest?.slice(1, 5)).toEqual([
      'alice',
      'Google',
      '2001:db8::7',
      'US',
    ]);
    expect(unknown?.slice(1)).toEqual([
      'test',
      'GitHub',
      'Unknown',
      'Unknown',
      'Unknown',
    ]);
    expect(signup?.slice(1, 5)).toEqual([
      'alice',
      'GitHubNew account',
      '203.0.113.7',
      'NZ',
    ]);
    // The whole browser shows on hover.
    expect(
      screen.getByTitle(/^Mozilla\/5\.0 \(X11; Linux x86_64/)
    ).toHaveTextContent('Firefox/140.0');
    expect(Object.fromEntries(loginRequests.at(-1) ?? [])).toEqual({
      'page[number]': '1',
      'page[size]': '25',
    });
  });

  it("opens a user's logins from their menu, and everyone's again", async () => {
    await openAdmin();
    const button = document.getElementById('adminUserMenuButton7');
    invariant(button, "alice's menu button is shown");
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('menuitem', {name: 'View logins'}));

    expect(screen.getByRole('tab', {name: 'Logins'})).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(await screen.findByText('Logins of alice')).toBeInTheDocument();
    await waitFor(async () => expect(await loginRows()).toHaveLength(2));
    expect(loginRequests.at(-1)?.get('filter[user_id]')).toBe('7');

    fireEvent.click(screen.getByTitle("Show everyone's logins"));

    await waitFor(async () => expect(await loginRows()).toHaveLength(3));
    expect(screen.queryByText('Logins of alice')).toBeNull();
    expect(loginRequests.at(-1)?.has('filter[user_id]')).toBe(false);
  });

  it('shows a provider it does not know by its name, and an empty list', async () => {
    server.use(
      http.get(`${API}/admin/logins`, ({request}) =>
        HttpResponse.json(
          listDocument(
            request.url,
            new URL(request.url).searchParams.has('filter[user_id]')
              ? []
              : [
                  {
                    type: 'AdminLogin',
                    id: '9',
                    attributes: {
                      created: '2026-09-28T14:00:00.000000',
                      provider: 'passkey',
                      signup: false,
                      ip: null,
                      country: null,
                      user_agent: null,
                      user_id: '7',
                      username: 'alice',
                    },
                  },
                ]
          )
        )
      )
    );
    await openAdmin();
    fireEvent.click(screen.getByRole('tab', {name: 'Logins'}));
    await waitFor(async () =>
      expect((await loginRows())[0]?.[2]).toBe('passkey')
    );

    fireEvent.click(screen.getByRole('tab', {name: 'Users'}));
    const button = await waitFor(() => {
      const found = document.getElementById('adminUserMenuButton7');
      invariant(found, "alice's menu button is shown");
      return found;
    });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('menuitem', {name: 'View logins'}));
    expect(await screen.findByText('No logins yet.')).toBeInTheDocument();
  });

  it("pages through a user's logins, keeping the filter", async () => {
    pagedLogins(30, () => false);
    await openAdmin();
    const button = document.getElementById('adminUserMenuButton7');
    invariant(button, "alice's menu button is shown");
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('menuitem', {name: 'View logins'}));
    await waitFor(async () => expect(await loginRows()).toHaveLength(25));

    fireEvent.click(screen.getByRole('button', {name: /next page/i}));

    await waitFor(async () => expect(await loginRows()).toHaveLength(5));
    expect(Object.fromEntries(loginRequests.at(-1) ?? [])).toEqual({
      'page[number]': '2',
      'page[size]': '25',
      'filter[user_id]': '7',
    });
    expect(screen.getByText('26–30 of 30')).toBeInTheDocument();
  });

  it('steps back a page when the one asked for is gone', async () => {
    // A deleted account's logins went with it: page 2 is past the end now.
    let deleted = false;
    pagedLogins(30, page => deleted && page > 1);
    await openAdmin();
    fireEvent.click(screen.getByRole('tab', {name: 'Logins'}));
    await waitFor(async () => expect(await loginRows()).toHaveLength(25));

    deleted = true;
    fireEvent.click(screen.getByRole('button', {name: /next page/i}));

    await waitFor(() =>
      expect(loginRequests.map(params => params.get('page[number]'))).toEqual([
        '1',
        '2',
        '1',
      ])
    );
    await waitFor(async () => expect(await loginRows()).toHaveLength(25));
    expect(document.getElementById('adminLoginsError')).toBeNull();
  });

  it('says so when the logins cannot load, and retries', async () => {
    let failing = true;
    server.use(
      http.get(`${API}/admin/logins`, ({request}) =>
        failing
          ? HttpResponse.json(
              errorDocument(500, CODES.serverError, 'A server error occurred.'),
              {status: 500}
            )
          : HttpResponse.json(listDocument(request.url, []))
      )
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await openAdmin();
    fireEvent.click(screen.getByRole('tab', {name: 'Logins'}));

    const error = await waitFor(() => {
      const found = document.getElementById('adminLoginsError');
      invariant(found, 'the load error is shown');
      return found;
    });
    failing = false;
    fireEvent.click(within(error).getByRole('button'));
    expect(await screen.findByText('No logins yet.')).toBeInTheDocument();
  });
});
