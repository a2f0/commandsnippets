/**
 * The staff-only admin API (backend-v2 `src/resources/admin.ts`), whose
 * responses are parsed with api-shared's document schemas: the accounts, the
 * audit log and the logins, and other users' data, read-only
 * (`adminSyncApi`).
 *
 * It calls `fetchApi` rather than `fetchWithAuth`, so the admin page can tell a
 * user who is not staff from one whose session is gone, but it signs out by
 * the same rule (`isSignedOutResponse`):
 * - 403 `permission_denied` (signed in, but not staff) keeps the session and
 *   raises AdminForbiddenError, so the page can say so.
 * - 403 `not_authenticated`, or a 403 with no code, signs out
 *   (`handleUnauthorized`) and raises AdminApiError.
 * - A write names the signed-in user (`EXPECTED_USER_HEADER`); a 409
 *   `user_mismatch` (the session is another user's) raises
 *   UserMismatchError, and the page leaves the session.
 * - Any other error, `origin_not_allowed` included, keeps the session and
 *   raises AdminApiError.
 *
 * `getStaffStatus` raises AdminSignedOutError on the 401 that `/user` answers
 * once the session has expired (or on a 403), and the page signs out.
 *
 * An OK response that does not fit its document schema raises AdminApiError
 * with status 0 (`Invalid admin API response: ...`), and keeps the session.
 */
import {
  CODES,
  DATA_VERSION_HEADER,
  EXPECTED_USER_HEADER,
} from '@commandsnippets/api-shared/messages';
import type {
  AdminAuditLogListParams,
  AdminLoginListParams,
  AdminUserListParams,
  AdminUserSortField,
  AdminUserUpdateAttributes,
  AdminUserUpdateDocument,
} from '@commandsnippets/api-shared/requests';
import {
  type AdminAuditLogEntry,
  type AdminLogin as AdminLoginResource,
  type AdminUser as AdminUserResource,
  adminAuditLogListDocumentSchema,
  adminLoginListDocumentSchema,
  adminUserDocumentSchema,
  adminUserListDocumentSchema,
  userDocumentSchema,
} from '@commandsnippets/api-shared/responses';
import type * as z from 'zod/mini';
import {handleUnauthorized, signedInUser} from '../auth/authUtils';
import type {SyncApi} from '../sync/sync';
import {fetchApi} from './apiVersion';
import {baseURL} from './baseUrl';
import {errorOf} from './errorDocument';
import {throwConflict} from './errors';
import {isSignedOutResponse} from './fetchWithAuth';
import {describeIssues, parseBody} from './parseResponse';
import {urlWithQuery} from './searchParams';
import {syncReads} from './syncReads';

export type {AdminUserSortField};

export interface AdminUser {
  id: string;
  username: string;
  email: string;
  isStaff: boolean;
  isActive: boolean;
  dateJoined: string;
  lastLogin: string | null;
  lastActive: string | null;
  loginCount: number;
  /** When staff marked the account for deletion; null if it is not marked. */
  dateMarkedForDeletion: string | null;
  entryCount: number;
  tagCount: number;
  /** Their active data version: the one the counts and their data are of. */
  dataVersion: number;
  /**
   * Where the login that made the account came from: its IP address and
   * country code; null when not on record (accounts made before it was).
   */
  registrationIp: string | null;
  registrationCountry: string | null;
}

export interface AdminAuditEntry {
  id: string;
  created: string;
  /** One of api-shared's `ADMIN_AUDIT_ACTIONS`, or a newer one. */
  action: string;
  actorUsername: string;
  targetUsername: string;
}

export interface AdminLogin {
  id: string;
  created: string;
  /** One of api-shared's `LOGIN_PROVIDERS`, or a newer one. */
  provider: string;
  /** The login that made the account. */
  signup: boolean;
  ip: string | null;
  /** ISO 3166-1 alpha-2, as Cloudflare located the address. */
  country: string | null;
  userAgent: string | null;
  userId: string;
  username: string;
}

/** A page of logins, of one account's (`userId`) or everyone's (null). */
export interface AdminLoginsQuery {
  userId: string | null;
  /** 1-based. */
  page: number;
  pageSize: number;
}

export interface AdminPage<T> {
  items: T[];
  page: number;
  pages: number;
  count: number;
}

export type AdminUserStatus = 'all' | 'active' | 'inactive';

export interface AdminUsersQuery {
  search: string;
  status: AdminUserStatus;
  sort: AdminUserSortField;
  descending: boolean;
  /** 1-based. */
  page: number;
  pageSize: number;
}

export class AdminForbiddenError extends Error {
  constructor() {
    super('The admin API is for staff only.');
    this.name = 'AdminForbiddenError';
  }
}

/** The session is gone (401 or 403 from `/user`): the user must sign in. */
export class AdminSignedOutError extends Error {
  constructor() {
    super('Not signed in.');
    this.name = 'AdminSignedOutError';
  }
}

export class AdminApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
  }
}

/**
 * An OK response whose body does not fit its endpoint's document schema:
 * AdminApiError (status 0) saying where (`parseBody`).
 */
const invalidAdminResponse = (issues: readonly z.core.$ZodIssue[]) =>
  new AdminApiError(0, `Invalid admin API response: ${describeIssues(issues)}`);

function toUser({id, attributes}: AdminUserResource): AdminUser {
  return {
    id,
    username: attributes.username,
    email: attributes.email,
    isStaff: attributes.is_staff,
    isActive: attributes.is_active,
    dateJoined: attributes.date_joined,
    lastLogin: attributes.last_login,
    lastActive: attributes.last_active,
    loginCount: attributes.login_count,
    dateMarkedForDeletion: attributes.date_marked_for_deletion,
    entryCount: attributes.entry_count,
    tagCount: attributes.tag_count,
    dataVersion: attributes.data_version,
    registrationIp: attributes.registration_ip,
    registrationCountry: attributes.registration_country,
  };
}

function toLogin({id, attributes}: AdminLoginResource): AdminLogin {
  return {
    id,
    created: attributes.created,
    provider: attributes.provider,
    signup: attributes.signup,
    ip: attributes.ip,
    country: attributes.country,
    userAgent: attributes.user_agent,
    userId: attributes.user_id,
    username: attributes.username,
  };
}

function toAuditEntry({id, attributes}: AdminAuditLogEntry): AdminAuditEntry {
  return {
    id,
    created: attributes.created,
    action: attributes.action,
    actorUsername: attributes.actor_username,
    targetUsername: attributes.target_username,
  };
}

interface ListDocument<R> {
  data: R[];
  meta: {pagination: {page: number; pages: number; count: number}};
}

/** A page of a list document, with its resources mapped by `toItem`. */
function toPage<R, T>(
  {data, meta}: ListDocument<R>,
  toItem: (resource: R) => T
): AdminPage<T> {
  const {page, pages, count} = meta.pagination;
  return {items: data.map(toItem), page, pages, count};
}

const ADMIN_URL = `${baseURL}/admin`;

async function adminFetch(
  url: string,
  init: RequestInit = {},
  /** The data version a read of a user's data is of (`DATA_VERSION_HEADER`). */
  version?: number
): Promise<unknown> {
  const user = signedInUser();
  // A write names the signed-in user, as every write does (`apiClient`).
  const named = (init.method ?? 'GET') !== 'GET' ? user : null;
  const response = await fetchApi(url, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/vnd.api+json',
      ...(named === null
        ? {}
        : {[EXPECTED_USER_HEADER]: encodeURIComponent(named)}),
      ...(version === undefined
        ? {}
        : {[DATA_VERSION_HEADER]: String(version)}),
    },
  });
  if (response.ok) {
    return response.json().catch(() => null);
  }
  const {code, detail} = await errorOf(response);
  throwConflict('Admin request failed', response.status, code, named);
  if (response.status === 403 && code === CODES.permissionDenied) {
    throw new AdminForbiddenError();
  }
  // The same sign-out rule as every other API call (fetchWithAuth).
  if (isSignedOutResponse(response.status, code)) {
    handleUnauthorized(user);
  }
  throw new AdminApiError(response.status, detail ?? response.statusText);
}

/**
 * Whether the signed-in user is staff, straight from the API: the stored flag
 * can be stale. `/user` answers 401 when the session has expired; that (or a
 * 403) raises AdminSignedOutError and leaves signing out to the page, where
 * `fetchWithAuth` would sign out from under it.
 */
export async function getStaffStatus(): Promise<boolean> {
  const response = await fetchApi(`${baseURL}/user/`, {
    credentials: 'include',
    headers: {'Content-Type': 'application/vnd.api+json'},
  });
  if (response.status === 401 || response.status === 403) {
    throw new AdminSignedOutError();
  }
  if (!response.ok) {
    throw new AdminApiError(response.status, response.statusText);
  }
  const body: unknown = await response.json().catch(() => null);
  return parseBody(userDocumentSchema, body, invalidAdminResponse).data
    .attributes.is_staff;
}

export async function listUsers(
  query: AdminUsersQuery,
  signal?: AbortSignal
): Promise<AdminPage<AdminUser>> {
  const search = query.search.trim();
  const params: AdminUserListParams = {
    'page[number]': query.page,
    'page[size]': query.pageSize,
    sort: query.descending ? `-${query.sort}` : query.sort,
    ...(search === '' ? {} : {'filter[search]': search}),
    ...(query.status === 'all'
      ? {}
      : {'filter[is_active]': query.status === 'active'}),
  };
  const init: RequestInit = signal === undefined ? {} : {signal};
  const body = await adminFetch(
    urlWithQuery(`${ADMIN_URL}/users`, params),
    init
  );
  return toPage(
    parseBody(adminUserListDocumentSchema, body, invalidAdminResponse),
    toUser
  );
}

async function updateUser(
  id: string,
  attributes: AdminUserUpdateAttributes
): Promise<AdminUser> {
  const document: AdminUserUpdateDocument = {
    data: {type: 'AdminUser', id, attributes},
  };
  const body = await adminFetch(
    `${ADMIN_URL}/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(document),
    }
  );
  return toUser(
    parseBody(adminUserDocumentSchema, body, invalidAdminResponse).data
  );
}

/** Deactivating an account also ends all of its sessions. */
export function setUserActive(
  id: string,
  isActive: boolean
): Promise<AdminUser> {
  return updateUser(id, {is_active: isActive});
}

/**
 * Marking an account for deletion also deactivates it and ends all of its
 * sessions; unmarking leaves it deactivated.
 */
export function setUserMarkedForDeletion(
  id: string,
  marked: boolean
): Promise<AdminUser> {
  return updateUser(id, {marked_for_deletion: marked});
}

/** The user named exactly `username`; AdminApiError 404 when there is none. */
async function findUser(username: string): Promise<AdminUser> {
  const params: AdminUserListParams = {'filter[username]': username};
  const body = await adminFetch(urlWithQuery(`${ADMIN_URL}/users`, params));
  const [user] = parseBody(
    adminUserListDocumentSchema,
    body,
    invalidAdminResponse
  ).data;
  if (user === undefined) {
    throw new AdminApiError(404, `No user named ${username}.`);
  }
  return toUser(user);
}

/**
 * The reads a sync of `username`'s data makes (`lib/sync/`), through the
 * admin API's read-only routes (`/admin/users/:id/tags`, ...): the same
 * keyset pages as the user's own `apiClient` reads. Only staff can make them.
 */
export function adminSyncApi(username: string, version?: number): SyncApi {
  // Looked up by each sync first (`getOwner`), and by a read made before.
  let id: string | null = null;
  const base = async () => {
    id ??= (await findUser(username)).id;
    return `${ADMIN_URL}/users/${encodeURIComponent(id)}`;
  };
  return {
    getOwner: async () => {
      const user = await findUser(username);
      id = user.id;
      return {
        id: user.id,
        username: user.username,
        dataVersion: user.dataVersion,
      };
    },
    atVersion: dataVersion => adminSyncApi(username, dataVersion),
    ...syncReads(async (path, params, schema) =>
      parseBody(
        schema,
        await adminFetch(
          urlWithQuery(`${await base()}${path}`, params),
          {},
          version
        ),
        invalidAdminResponse
      )
    ),
  };
}

export async function listAuditLog(
  page: number,
  pageSize: number,
  signal?: AbortSignal
): Promise<AdminPage<AdminAuditEntry>> {
  const params: AdminAuditLogListParams = {
    'page[number]': page,
    'page[size]': pageSize,
  };
  const init: RequestInit = signal === undefined ? {} : {signal};
  const body = await adminFetch(
    urlWithQuery(`${ADMIN_URL}/audit_log`, params),
    init
  );
  return toPage(
    parseBody(adminAuditLogListDocumentSchema, body, invalidAdminResponse),
    toAuditEntry
  );
}

/** Logins, newest first: everyone's, or one account's. */
export async function listLogins(
  query: AdminLoginsQuery,
  signal?: AbortSignal
): Promise<AdminPage<AdminLogin>> {
  const params: AdminLoginListParams = {
    'page[number]': query.page,
    'page[size]': query.pageSize,
    ...(query.userId === null ? {} : {'filter[user_id]': Number(query.userId)}),
  };
  const init: RequestInit = signal === undefined ? {} : {signal};
  const body = await adminFetch(
    urlWithQuery(`${ADMIN_URL}/logins`, params),
    init
  );
  return toPage(
    parseBody(adminLoginListDocumentSchema, body, invalidAdminResponse),
    toLogin
  );
}
