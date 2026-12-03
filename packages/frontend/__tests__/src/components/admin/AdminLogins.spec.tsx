import {CODES} from '@commandsnippets/api-shared';
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import invariant from 'invariant';
import {HttpResponse, http} from 'msw/http';

import {errorDocument, listDocument} from '../../../../src/msw/documents';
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
