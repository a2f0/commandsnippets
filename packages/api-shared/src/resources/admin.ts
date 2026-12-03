/**
 * The staff-only admin API (`/api/v1/admin`): `AdminUser` accounts, the
 * `AdminAuditLogEntry` log of changes to them, and every `AdminLogin`.
 * Their requests are in `requests/admin.ts`.
 */
import * as z from 'zod/mini';
import {
  countSchema,
  resourceIdSchema,
  resourceSchema,
  timestampSchema,
  versionSchema,
} from '../jsonapi/response';
import {ADMIN_AUDIT_LOG_ENTRY, ADMIN_LOGIN, ADMIN_USER} from './types';

// Users

export const adminUserAttributesSchema = z.object({
  username: z.string(),
  email: z.string(),
  is_staff: z.boolean(),
  is_active: z.boolean(),
  date_joined: timestampSchema,
  last_login: z.nullable(timestampSchema),
  /** The latest authenticated request or login; null if neither is on record. */
  last_active: z.nullable(timestampSchema),
  login_count: countSchema,
  date_updated: timestampSchema,
  /**
   * When staff marked the account for deletion (which also deactivated it);
   * null if it is not marked.
   */
  date_marked_for_deletion: z.nullable(timestampSchema),
  /** Live (not deleted) entries and tags, of the active data version. */
  entry_count: countSchema,
  tag_count: countSchema,
  /** The user's active data version (see `User`'s `data_version`). */
  data_version: versionSchema,
  /**
   * Where the login that made the account came from: its IP address and
   * country (ISO 3166-1 alpha-2, as Cloudflare locates it). Null when not
   * on record, as for accounts made before they were recorded.
   */
  registration_ip: z.nullable(z.string()),
  registration_country: z.nullable(z.string()),
});

export const adminUserSchema = resourceSchema(
  ADMIN_USER,
  adminUserAttributesSchema
);

export type AdminUserAttributes = z.output<typeof adminUserAttributesSchema>;
export type AdminUser = z.output<typeof adminUserSchema>;

// The audit log

/**
 * The actions the API records. It adds more over time, so an entry's
 * `action` is any string: a client shows one it does not know by its name
 * rather than failing on the page.
 */
export const ADMIN_AUDIT_ACTIONS = [
  'activate_user',
  'deactivate_user',
  'mark_user_for_deletion',
  'unmark_user_for_deletion',
] as const;

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

/**
 * Usernames are copied in, so an entry still reads after its users are
 * deleted (their ids are then null).
 */
export const adminAuditLogEntryAttributesSchema = z.object({
  created: timestampSchema,
  action: z.string(),
  actor_id: z.nullable(resourceIdSchema),
  actor_username: z.string(),
  target_user_id: z.nullable(resourceIdSchema),
  target_username: z.string(),
});

export const adminAuditLogEntrySchema = resourceSchema(
  ADMIN_AUDIT_LOG_ENTRY,
  adminAuditLogEntryAttributesSchema
);

export type AdminAuditLogEntryAttributes = z.output<
  typeof adminAuditLogEntryAttributesSchema
>;
export type AdminAuditLogEntry = z.output<typeof adminAuditLogEntrySchema>;

// Logins

/**
 * The providers the API logs in with. A login's `provider` is any string, as
 * an audit entry's `action` is: a client shows one it does not know by its
 * name.
 */
export const LOGIN_PROVIDERS = ['github', 'google'] as const;

export type LoginProvider = (typeof LOGIN_PROVIDERS)[number];

/**
 * A login, as the request that made it showed it. `signup` marks the login
 * that made the account. `ip`, `country` (ISO 3166-1 alpha-2, as Cloudflare
 * locates the address) and `user_agent` (cut to 512 characters) are null
 * when the request showed none. Logins go with their account, so each names
 * one there is.
 */
export const adminLoginAttributesSchema = z.object({
  created: timestampSchema,
  provider: z.string(),
  signup: z.boolean(),
  ip: z.nullable(z.string()),
  country: z.nullable(z.string()),
  user_agent: z.nullable(z.string()),
  user_id: resourceIdSchema,
  username: z.string(),
});

export const adminLoginSchema = resourceSchema(
  ADMIN_LOGIN,
  adminLoginAttributesSchema
);

export type AdminLoginAttributes = z.output<typeof adminLoginAttributesSchema>;
export type AdminLogin = z.output<typeof adminLoginSchema>;
