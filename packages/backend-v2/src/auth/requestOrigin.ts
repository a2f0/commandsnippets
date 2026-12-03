/**
 * Where a login came from, as its request shows it, for the login records
 * staff read (`users_login`, and an account's registration columns).
 *
 * The API is served only from its custom domains, so every request comes
 * through Cloudflare, which sets `CF-Connecting-IP` to the client's address
 * (replacing any the client sent) and locates it (`request.cf.country`).
 * `X-Forwarded-For` is the client's to write, so it is never read.
 */

/** What the request showed: each null when it showed nothing usable. */
export interface RequestOrigin {
  ip: string | null;
  /** ISO 3166-1 alpha-2, or Cloudflare's `T1` (Tor) or `XX` (unknown). */
  country: string | null;
  user_agent: string | null;
}

/** `users_login.user_agent`'s limit, in characters. */
export const USER_AGENT_MAX_LENGTH = 512;

/** An IPv4 or IPv6 address's characters, no longer than one can be. */
const IP_PATTERN = /^[0-9A-Fa-f:.]{2,45}$/;
const COUNTRY_PATTERN = /^[A-Z0-9]{2}$/;

function ipOf(request: Request): string | null {
  const ip = request.headers.get('CF-Connecting-IP')?.trim() ?? '';
  return IP_PATTERN.test(ip) ? ip : null;
}

function countryOf(request: Request): string | null {
  // `cf` is absent outside Cloudflare (in tests, say), and typed as either
  // an incoming request's properties or an outgoing one's.
  const cf: unknown = request.cf;
  const country =
    typeof cf === 'object' && cf !== null && 'country' in cf
      ? cf.country
      : undefined;
  return typeof country === 'string' && COUNTRY_PATTERN.test(country)
    ? country
    : null;
}

/** The User-Agent, cut to the column's limit (whole code points). */
function userAgentOf(request: Request): string | null {
  const userAgent = request.headers.get('User-Agent')?.trim() ?? '';
  if (userAgent === '') {
    return null;
  }
  return [...userAgent].slice(0, USER_AGENT_MAX_LENGTH).join('');
}

export function requestOrigin(request: Request): RequestOrigin {
  return {
    ip: ipOf(request),
    country: countryOf(request),
    user_agent: userAgentOf(request),
  };
}
