import { SCRIPT_PATH_RE, TRACKING_DOMAIN_CHECK_PATH } from '@amable/api-types';
import type { Context, MiddlewareHandler } from 'hono';
import { ONE_CLICK_RE } from '../email/routes';
import type { Env } from '../env';
import { handlePortal } from '../portal/routes';
import { handleShortlinkRequest, isShortlinkPath } from '../shortlinks/redirect';
import { fromPublicCache } from './cached';
import { lookupDevPortal, lookupHost, normalizeHost, type EdgeHost } from './hosts';

/**
 * Hostnames dedicated to one function of a workspace: short links and the
 * student portal. ONE host lookup per request (`./hosts.ts`) says what a
 * hostname is, before any other route runs:
 *
 * - portal host: the portal answers every path and method (its own
 *   whitelist, 404 for the rest); nothing else ever runs on that origin, where
 *   the students' session cookie lives; its `www.` redirects to it;
 * - shortlink host: `GET /` and `GET /<key>` are the link redirect, the rest
 *   goes on to the other routes (which never serve a shortlink hostname);
 * - any other host: the other routes.
 *
 * A lookup that fails (core unreachable, no cached or R2 copy of the answer)
 * is a 503 for every route that serves pages (D1 = B, spec M8): a portal
 * hostname must never serve the HTML of another route. The routes that never
 * serve a page (`passesWithoutHost`) go on as before the portal. `/health` is
 * the same on every host (domain verification) and needs no lookup.
 * `/_portal/<slug>/…` mirrors the portal of a workspace in local dev only
 * (`ENVIRONMENT=dev`); elsewhere it is an ordinary path.
 */

const DEV_PORTAL_RE = /^\/_portal(?:\/([^/]*)(\/.*)?)?$/;

/** Prefix of the funnel link routes on the shared edge host (`SITE_PATH_PREFIX`). */
const SITE_PREFIX = '(?:/s/st_[a-z2-7]{20})?';

/**
 * Routes that never serve a page, by method, mirroring their handlers so that
 * none of them can end in the landing page catch-all (`GET *`): tracking
 * (`/e`, `/e/server`, the tracker scripts), the widget bundles, email clicks
 * and the open pixel, funnel links and postbacks, the tracking domain probe
 * and the Stripe webhook. Everything else is a page or belongs to one (landing
 * pages, `/p`, `/m` media, sitemaps, forms, booking, signing, checkout, the
 * portal): unknown routes fail closed too.
 */
const NON_PAGE_ROUTES: ReadonlyArray<readonly [methods: string, path: RegExp]> = [
  ['GET POST OPTIONS', /^\/e$/],
  ['POST', /^\/e\/server$/],
  ['GET', /^\/(?:s\.js|s\.cookieless\.js|s\.hash\.js|s-d\.js)$/],
  ['GET', /^\/(?:forms|booking|checkout|sign|video|video-hls)\.js$/],
  // The data and files of a video; its hosted page (`/vd/<slug>/<id>`) is a page.
  ['GET POST', /^\/vd\/[^/]+\/[^/]+\/.+$/],
  ['GET', /^\/[ro]\/[^/]+$/],
  [
    'GET',
    new RegExp(
      `^${SITE_PREFIX}(?:/go/[A-Za-z0-9_]+-[A-Za-z0-9_]+(?:/[^/]+){0,2}|/go/[^/]+/[^/]+/a/[^/]+|/a/[^/]+|/pb(?:/event)?/?)$`,
    ),
  ],
  ['GET', new RegExp(`^${TRACKING_DOMAIN_CHECK_PATH.replace(/\./g, '\\.')}$`)],
  ['POST', /^\/c\/[^/]+\/stripe\/webhook$/],
];

/** `/<dir>/<name>`, `/<dir>/<name>[-l|-h|-d].js`: the neutral tracking paths of a site. */
const NEUTRAL_RE = /^\/([a-z0-9]{6,16})\/([a-z0-9]{2,16})(\.js|-[lhd]\.js)?$/;

/** A route that never serves a page: it runs even when the host lookup failed. */
async function passesWithoutHost(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
  const path = new URL(c.req.url).pathname;
  if (NON_PAGE_ROUTES.some(([methods, re]) => methods.split(' ').includes(method) && re.test(path)))
    return true;
  const neutral = NEUTRAL_RE.exec(path);
  if (neutral !== null && SCRIPT_PATH_RE.test(`${neutral[1] ?? ''}/${neutral[2] ?? ''}`)) {
    // Scripts; events (POST, preflight); the site mode only with `site` (as `neutralOnly`).
    if (neutral[3] !== undefined) return method === 'GET';
    return (
      method === 'POST' ||
      method === 'OPTIONS' ||
      (method === 'GET' && c.req.query('site') !== undefined)
    );
  }
  // RFC 8058 one-click unsubscribe answers text; the preferences page and its form are HTML.
  if (method === 'POST' && /^\/unsub\/[^/]+$/.test(path)) {
    return ONE_CLICK_RE.test((await c.req.text()).slice(0, 2048));
  }
  return false;
}

function plain(status: 404 | 503, text: string): Response {
  return new Response(text, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      ...(status === 503 ? { 'retry-after': '30' } : {}),
    },
  });
}

function waitUntilOf(c: Parameters<MiddlewareHandler<{ Bindings: Env }>>[0]) {
  return (promise: Promise<unknown>) => {
    try {
      c.executionCtx.waitUntil(promise);
    } catch {
      // No execution context (tests): the promise still runs.
    }
  };
}

/** Mounted right after the baseline headers, on every method and path. */
export const dedicatedHostMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const url = new URL(c.req.url);
  if (url.pathname === '/health') return next();
  const dev = c.env.ENVIRONMENT === 'dev' ? DEV_PORTAL_RE.exec(url.pathname) : null;
  if (dev !== null) {
    const slug = dev[1] ?? '';
    if (slug === '') return plain(404, 'Not found');
    let portal: EdgeHost | null;
    try {
      portal = await lookupDevPortal(c.env, slug);
    } catch (error) {
      console.error('[hosts]', error);
      return plain(503, 'Service unavailable');
    }
    if (portal === null) return plain(404, 'Not found');
    return handlePortal(c, portal, `/_portal/${slug}`, dev[2] ?? '/');
  }
  let host: EdgeHost | null;
  try {
    host = await lookupHost(c.env, url.hostname, Date.now(), (address) =>
      fromPublicCache(c, 'host', address),
    );
  } catch (error) {
    console.error('[hosts]', error);
    if (await passesWithoutHost(c)) return next();
    return plain(503, 'Service unavailable');
  }
  if (host === null) return next();
  if (host.kind === 'portal') {
    // One origin for the students' session cookie: the `www.` leads to the domain.
    if (host.hostname !== null && host.hostname !== normalizeHost(url.hostname)) {
      url.hostname = host.hostname;
      return c.redirect(url.toString(), 308);
    }
    return handlePortal(c, host, '', url.pathname);
  }
  if (!isShortlinkPath(c.req.method, url.pathname)) return next();
  return handleShortlinkRequest(
    c.req.raw,
    c.env,
    { tenantSlug: host.tenantSlug, domainId: host.domainId ?? '' },
    waitUntilOf(c),
  );
};
