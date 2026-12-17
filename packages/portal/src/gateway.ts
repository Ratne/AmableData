import type { PortalConfig } from './types';

/**
 * Edge ↔ core contract of the student portal (spec §5.3). The edge serves the
 * portal on its own hostname (`domains.kind = 'portal'`) and forwards every
 * `/portal/api/*` call to one core op; the core checks the session in every
 * op (no session cache on the edge).
 *
 * The session token lives only in the `__Host-psid` cookie: the edge sends its
 * value to the core inside the signed envelope (`session`), and the core hands
 * a new one back only in `PORTAL_SESSION_HEADER`, never in a JSON body. The
 * edge turns that header into the cookie and drops it.
 */

/** Session cookie on the portal host (HttpOnly; Secure; SameSite=Lax; Path=/). */
export const PORTAL_SESSION_COOKIE = '__Host-psid';
/** Every request that changes something carries it (`1`), with an `Origin` of the portal host. */
export const PORTAL_CSRF_HEADER = 'x-portal-csrf';
/** Core → edge only: a new session token for the cookie. */
export const PORTAL_SESSION_HEADER = 'x-amable-portal-session';
/** Core → edge only: absolute expiry of that session (epoch ms), the cookie lifetime. */
export const PORTAL_SESSION_EXPIRES_HEADER = 'x-amable-portal-session-expires';

/** Session and magic link tokens: 32 random bytes, base64url. */
export const PORTAL_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Ids in portal paths (ULID). */
export const PORTAL_ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** Largest JSON body the edge forwards to the core. */
export const PORTAL_BODY_MAX_BYTES = 16 * 1024;

/** JSON op: what the page needs before any sign-in (inline config of `index.html`). */
export const PORTAL_CONFIG_OP = 'portal.config';

/** Raw ops (answer a `Response`): one per `/portal/api/*` route, plus the logo. */
export const PORTAL_RAW_OPS = [
  'portal.auth.link',
  'portal.auth.consume',
  'portal.auth.password',
  'portal.auth.logout',
  'portal.me.get',
  'portal.me.locale',
  'portal.me.password',
  'portal.catalog',
  'portal.course',
  'portal.lesson',
  'portal.file',
  'portal.logo',
  'portal.lesson.progress',
  'portal.lesson.complete',
] as const;
export type PortalRawOp = (typeof PORTAL_RAW_OPS)[number];

/**
 * Input of every raw op: the cookie value, the id of the path, the JSON body,
 * the `Range` and `If-Range` of a file download, the base of the URLs in the answer
 * (`/_portal/<slug>` on the dev mirror, accepted by the core only in dev) and,
 * for the lesson, `hls: 'native'` when the browser plays HLS itself (old
 * iPhones: video URLs not bound to the cookie, spec §4.7).
 */
export interface PortalRawInput {
  readonly session: string | null;
  readonly id?: string;
  readonly body?: unknown;
  readonly range?: string;
  readonly if_range?: string;
  readonly base?: string;
  readonly hls?: 'native';
}

/** Base of the dev mirror (`PortalConfig.base`), empty on a portal hostname. */
export const PORTAL_BASE_RE = /^(?:\/_portal\/[a-z0-9][a-z0-9-]{0,99})?$/;

export type PortalGatewayOps = {
  [PORTAL_CONFIG_OP]: { input: Record<string, never>; output: Omit<PortalConfig, 'base'> };
};
