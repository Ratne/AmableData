import {
  SHORTLINK_HOST_GATEWAY_OP,
  type GatewayTenantRef,
  type ShortlinkGatewayOps,
} from '@amable/api-types';
import type { FormsGatewayOps } from '@amable/forms';
import type { Env } from '../env';
import { callCore, callCoreRaw, GatewayCallError, NO_CLIENT } from '../gateway';
import { fontFile } from '../pages/fonts';
import { pageResponse, sitemapResponse } from '../pages/render';
import { fromCopies } from './copies';

/**
 * What the public cache stores: each answer is made from the public address
 * alone (see `cacheKey`). `cache-control` says for how long, `cache-tag` which
 * change empties it, `no-store` that it must not be kept. Core failures are
 * never stored: while the core is down the last good copy stays online.
 */

export const MEDIA_BROWSER_CACHE = 'x-browser-cache-control';
const NO_STORE = { 'cache-control': 'no-store' };

/** Landing pages live on their own host, or under `/p/<slug>` on the edge origin. */
function site(url: URL): { ref: GatewayTenantRef; host: string | null; base: string } {
  const slug = /^\/p\/([^/]+)/.exec(url.pathname)?.[1];
  if (slug !== undefined) return { ref: { slug }, host: null, base: `/p/${slug}` };
  return { ref: { host: url.host.toLowerCase() }, host: url.hostname.toLowerCase(), base: '' };
}

function failed(error: unknown): Response {
  if (error instanceof GatewayCallError) {
    return Response.json(error.body, { status: error.body.status, headers: NO_STORE });
  }
  console.error('[public] gateway call failed', error);
  return new Response('Service unavailable', { status: 503, headers: NO_STORE });
}

/** `variant`: `<width>.<format>` of a lighter image, empty for the file as it was uploaded. */
async function media(env: Env, url: URL, variant: string): Promise<Response> {
  const [, , slug = '', file = ''] = url.pathname.split('/');
  const ask = (extra: object) =>
    callCoreRaw(env, 'pages.media', { slug }, NO_CLIENT, { file, ...extra });
  try {
    const [width, format] = variant.split('.');
    let res = await ask(
      variant === ''
        ? {}
        : { variant: { width: width === 'full' ? width : Number(width), format } },
    );
    // A core of an earlier release does not know the versions.
    const oldCore = variant !== '' && res.status === 400;
    if (oldCore) res = await ask({});
    if (!res.ok) return new Response(res.body, { status: res.status, headers: NO_STORE });
    const response = new Response(res.body, res);
    response.headers.set('cache-tag', `media:${file}`);
    const forBrowser =
      (oldCore && res.ok ? 'public, max-age=30' : res.headers.get('cache-control')) ?? 'no-store';
    response.headers.set(MEDIA_BROWSER_CACHE, forBrowser);
    // The original in place of a version that is being made: asked again soon.
    if (!forBrowser.includes('immutable')) {
      response.headers.set('cache-control', forBrowser);
      return response;
    }
    // The browser keeps it for as long as the core says (see `MEDIA_BROWSER_CACHE`); our
    // copy is checked daily, in case the notice that the file was deleted got lost.
    response.headers.set('cache-control', 'public, max-age=86400, stale-while-revalidate=2592000');
    return response;
  } catch (error) {
    return failed(error);
  }
}

async function form(env: Env, url: URL): Promise<Response> {
  const [, , slug = '', formId = ''] = url.pathname.split('/');
  try {
    const { value } = await callCore<FormsGatewayOps, 'forms.config'>(
      env,
      'forms.config',
      { slug },
      NO_CLIENT,
      { formId },
    );
    return Response.json(value, {
      headers: {
        'cache-control': 'public, max-age=30, stale-while-revalidate=86400, stale-if-error=86400',
        'cache-tag': `form:${formId}`,
      },
    });
  } catch (error) {
    return failed(error);
  }
}

/** Dedicated hostname (short links, student portal), `null` for any other: asked before every request. */
async function shortlinkHost(env: Env, url: URL): Promise<Response> {
  const host = url.hostname.toLowerCase();
  const headers = {
    'cache-control': 'public, max-age=60, stale-while-revalidate=86400, stale-if-error=86400',
    'cache-tag': `host:${host}`,
  };
  try {
    const { tenant, value } = await callCore<ShortlinkGatewayOps, typeof SHORTLINK_HOST_GATEWAY_OP>(
      env,
      SHORTLINK_HOST_GATEWAY_OP,
      { host },
      NO_CLIENT,
      {},
    );
    return Response.json(
      {
        // A core of an earlier release only knew shortlink hosts.
        kind: value.kind ?? 'shortlink',
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        domainId: value.domainId,
        hostname: value.hostname ?? null,
      },
      { headers },
    );
  } catch (error) {
    if (error instanceof GatewayCallError && error.body.status === 404) {
      return Response.json(null, { headers });
    }
    return failed(error);
  }
}

/** Answers that every visit to a site needs, so they also have a copy in R2. */
const WITH_COPY = new Set(['/page', '/form', '/host']);

export function publicOrigin(
  request: Request,
  env: Env,
  background: (task: Promise<unknown>) => void,
): Promise<Response> {
  return WITH_COPY.has(new URL(request.url).pathname)
    ? fromCopies(env, request, background, (again) => makeAnswer(again, env))
    : makeAnswer(request, env);
}

export async function makeAnswer(request: Request, env: Env): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const url = new URL(searchParams.get('url') ?? '');
  switch (pathname) {
    case '/page': {
      const { ref, host, base } = site(url);
      const path = url.pathname.slice(base.length);
      return pageResponse(env, {
        ref,
        host,
        path: path === '' ? '/' : path,
        url: url.origin + (host === null && path === '/' ? base : url.pathname),
      });
    }
    case '/sitemap': {
      const { ref, host, base } = site(url);
      return sitemapResponse(env, ref, host, url.origin + base);
    }
    case '/media':
      return media(env, url, searchParams.get('variant') ?? '');
    case '/font':
      return fontFile(url);
    case '/form':
      return form(env, url);
    case '/host':
      return shortlinkHost(env, url);
    default:
      return new Response('Not found', { status: 404, headers: NO_STORE });
  }
}
