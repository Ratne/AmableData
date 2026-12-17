import { checkCsrf } from '@amable/auth';
import {
  PORTAL_BODY_MAX_BYTES,
  PORTAL_CSRF_HEADER,
  PORTAL_PAGE_RE,
  PORTAL_SESSION_COOKIE,
  PORTAL_SESSION_EXPIRES_HEADER,
  PORTAL_SESSION_HEADER,
  type PortalRawInput,
  type PortalRawOp,
} from '@amable/portal';
import { PORTAL_APP_BUNDLE, PORTAL_APP_BUNDLE_HASH } from '@amable/portal/bundle';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Env } from '../env';
import { callCoreRaw, clientInfo, NO_CLIENT } from '../gateway';
import { pagesEdgeRoutes } from '../pages/routes';
import type { EdgeHost } from '../public/hosts';
import { jsonResponders, readBoundedText, serveBundle } from '../public/http';
import { portalRef } from './ref';
import { portalMessage, portalShell } from './shell';
import { serveVideo } from './video';

/**
 * The student portal on its own hostname (spec §5.1-5.3). Called for every
 * request on a portal host (and on the dev mirror `/_portal/<slug>`, with
 * `path` relative to it); it never hands a request to the other edge routes:
 *
 * - `/health` (dev mirror; on the host it is answered before the lookup)
 * - `/portal/api/*`: JSON API, one core op per route, session in the core
 * - `/portal/assets/app.js` (bundle, hash ETag), `/portal/assets/logo`
 * - `/v/*`: signed HLS files (`./video.ts`)
 * - `/m/<own slug>/<file>`: the public media of the workspace (course covers)
 * - the SPA pages (`PORTAL_PAGE_RE`, GET): `index.html` (`./shell.ts`)
 * - anything else: 404. Never the public cache for portal answers.
 */

type Ctx = Context<{ Bindings: Env }>;

const ID = '([0-9A-HJKMNP-TV-Z]{26})';

const API: ReadonlyArray<{ method: string; path: RegExp; op: PortalRawOp; body?: true }> = [
  { method: 'POST', path: /^auth\/link$/, op: 'portal.auth.link', body: true },
  { method: 'POST', path: /^auth\/consume$/, op: 'portal.auth.consume', body: true },
  { method: 'POST', path: /^auth\/password$/, op: 'portal.auth.password', body: true },
  { method: 'POST', path: /^auth\/logout$/, op: 'portal.auth.logout' },
  { method: 'GET', path: /^me$/, op: 'portal.me.get' },
  { method: 'PATCH', path: /^me$/, op: 'portal.me.locale', body: true },
  { method: 'PUT', path: /^me\/password$/, op: 'portal.me.password', body: true },
  { method: 'GET', path: /^catalog$/, op: 'portal.catalog' },
  { method: 'GET', path: new RegExp(`^courses/${ID}$`), op: 'portal.course' },
  { method: 'GET', path: new RegExp(`^lessons/${ID}$`), op: 'portal.lesson' },
  {
    method: 'POST',
    path: new RegExp(`^lessons/${ID}/progress$`),
    op: 'portal.lesson.progress',
    body: true,
  },
  {
    method: 'POST',
    path: new RegExp(`^lessons/${ID}/complete$`),
    op: 'portal.lesson.complete',
    body: true,
  },
  { method: 'GET', path: new RegExp(`^files/${ID}$`), op: 'portal.file' },
];

/** Headers of a file download kept from the core answer (never the internal ones). */
const FILE_HEADERS = [
  'content-type',
  'content-length',
  'content-disposition',
  'content-security-policy',
  'x-content-type-options',
  'accept-ranges',
  'content-range',
  'etag',
  'cache-control',
];

const { errorJson, fromGatewayError } = jsonResponders('portal', 'portal service unavailable', {});

/** `__Host-` cookie: Secure, Path=/, no Domain; HttpOnly and Lax. */
function sessionCookie(token: string, maxAgeS: number): string {
  return `${PORTAL_SESSION_COOKIE}=${token}; Max-Age=${String(Math.max(0, maxAgeS))}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

async function readBody(
  c: Ctx,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  if (!(c.req.header('content-type') ?? '').toLowerCase().includes('application/json')) {
    return { ok: false, response: errorJson(415, 'unsupported_media_type', 'send JSON') };
  }
  const raw = await readBoundedText(c, PORTAL_BODY_MAX_BYTES);
  if (raw === null)
    return { ok: false, response: errorJson(413, 'payload_too_large', 'request too large') };
  try {
    return { ok: true, value: raw === '' ? {} : (JSON.parse(raw) as unknown) };
  } catch {
    return { ok: false, response: errorJson(400, 'bad_request', 'invalid JSON') };
  }
}

/** Error answer of the core (`{ ok: false, error }` or a plain `{ error, message }`) as a portal error. */
async function coreError(
  res: Response,
): Promise<{ code: string; message: string; response: Response }> {
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: unknown; message?: unknown; details?: unknown } | string;
    message?: unknown;
  } | null;
  const error = body?.error;
  const code =
    typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : typeof error === 'string'
        ? error
        : 'error';
  const message =
    typeof error === 'object' && typeof error.message === 'string'
      ? error.message
      : typeof body?.message === 'string'
        ? body.message
        : 'request failed';
  const details = typeof error === 'object' ? error.details : undefined;
  return { code, message, response: errorJson(res.status, code, message, details) };
}

/**
 * Core answer → browser answer: the new session token of the internal header
 * becomes the cookie (and never leaves otherwise); an invalid session or a
 * logout clears it.
 */
async function relay(res: Response, op: PortalRawOp): Promise<Response> {
  let out: Response;
  if (!res.ok && res.status !== 206 && res.status !== 416) {
    const failed = await coreError(res);
    out = failed.response;
    // The session is gone (revoked, expired, contact deleted): the cookie goes too. Not on
    // other 401s (a used link, a wrong password), which leave the current session alone.
    if (failed.code === 'unauthorized' && failed.message === 'session_invalid') {
      out.headers.append('set-cookie', sessionCookie('', 0));
    }
    // A limit of the core says when to try again (reads of the portal, L2).
    const retry = res.status === 429 ? res.headers.get('retry-after') : null;
    if (retry !== null && /^\d{1,5}$/.test(retry)) out.headers.set('retry-after', retry);
  } else if (op === 'portal.file') {
    const headers = new Headers();
    for (const name of FILE_HEADERS) {
      const value = res.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    out = new Response(res.body, { status: res.status, headers });
  } else {
    out = new Response(res.body, {
      status: res.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }
  const token = res.headers.get(PORTAL_SESSION_HEADER);
  const expires = Number(res.headers.get(PORTAL_SESSION_EXPIRES_HEADER));
  if (res.ok && token !== null && token !== '' && Number.isFinite(expires)) {
    out.headers.append(
      'set-cookie',
      sessionCookie(token, Math.floor((expires - Date.now()) / 1000)),
    );
  } else if (op === 'portal.auth.logout') {
    out.headers.append('set-cookie', sessionCookie('', 0));
  }
  return out;
}

async function portalApi(c: Ctx, host: EdgeHost, base: string, rest: string): Promise<Response> {
  const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
  const route = API.find((r) => r.method === method && r.path.test(rest));
  if (route === undefined) return errorJson(404, 'not_found', 'not found');
  if (method !== 'GET') {
    const csrf = checkCsrf({
      method,
      origin: c.req.header('origin') ?? null,
      customHeader: c.req.header(PORTAL_CSRF_HEADER) === '1' ? '1' : null,
      allowedOrigins: [new URL(c.req.url).origin],
    });
    if (csrf !== null) return errorJson(403, 'csrf_rejected', csrf);
  }
  let body: unknown;
  if (route.body === true) {
    const read = await readBody(c);
    if (!read.ok) return read.response;
    body = read.value;
  }
  const id = route.path.exec(rest)?.[1];
  const range = route.op === 'portal.file' ? c.req.header('range') : undefined;
  const ifRange = route.op === 'portal.file' ? c.req.header('if-range') : undefined;
  // The app plays HLS natively (old iPhones): video URLs without the cookie binding.
  const native = route.op === 'portal.lesson' && c.req.query('hls') === 'native';
  const input: PortalRawInput = {
    session: getCookie(c, PORTAL_SESSION_COOKIE) ?? null,
    ...(id === undefined ? {} : { id }),
    ...(body === undefined ? {} : { body }),
    ...(range === undefined ? {} : { range }),
    ...(ifRange === undefined ? {} : { if_range: ifRange }),
    ...(base === '' ? {} : { base }),
    ...(native ? { hls: 'native' as const } : {}),
  };
  try {
    const res = await callCoreRaw(c.env, route.op, portalRef(c, host), clientInfo(c), input);
    return await relay(res, route.op);
  } catch (error) {
    return fromGatewayError(error);
  }
}

async function portalLogo(c: Ctx, host: EdgeHost): Promise<Response> {
  try {
    const res = await callCoreRaw(c.env, 'portal.logo', portalRef(c, host), NO_CLIENT, {
      session: null,
    });
    if (!res.ok) return portalMessage(c, 404, 'notFound');
    const headers = new Headers();
    for (const name of FILE_HEADERS) {
      const value = res.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return new Response(res.body, { headers });
  } catch (error) {
    console.error('[portal] logo failed', error);
    return portalMessage(c, 503, 'unavailable');
  }
}

/** The covers of the courses: the workspace's own public media route, nothing else of `/m/`. */
function media(c: Ctx, host: EdgeHost, path: string): Promise<Response> | null {
  const match = /^\/m\/([^/]+)\/([^/]+)$/.exec(path);
  if (match === null || match[1] !== host.tenantSlug) return null;
  const url = new URL(c.req.url);
  const request = new Request(new URL(`${path}${url.search}`, url.origin), c.req.raw);
  let ctx: Ctx['executionCtx'] | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    // No execution context (tests).
  }
  return Promise.resolve(pagesEdgeRoutes.fetch(request, c.env, ctx));
}

export async function handlePortal(
  c: Ctx,
  host: EdgeHost,
  base: string,
  path: string,
): Promise<Response> {
  const read = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (path.startsWith('/portal/api/')) {
    return portalApi(c, host, base, path.slice('/portal/api/'.length));
  }
  if (!read) return portalMessage(c, 404, 'notFound', base);
  if (path === '/health') return c.json({ ok: true, worker: 'amable-edge' });
  if (path === '/portal/assets/app.js')
    return serveBundle(c, PORTAL_APP_BUNDLE, PORTAL_APP_BUNDLE_HASH);
  if (path === '/portal/assets/logo') return portalLogo(c, host);
  if (path.startsWith('/v/')) return serveVideo(c, host, path);
  const file = media(c, host, path);
  if (file !== null) return file;
  if (PORTAL_PAGE_RE.test(path)) return portalShell(c, host, base);
  return portalMessage(c, 404, 'notFound', base);
}
