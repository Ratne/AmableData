import { hostMatches, VIDEO_FRAME_SCRIPT, type GatewayTenantRef } from '@amable/api-types';
import {
  builderPageCsp,
  renderBuilderPage,
  type PagesGatewayOps,
  type PublishedPage,
} from '@amable/builder';
import '@amable/builder/phosphor-all';
import { BOOKING_WIDGET_BUNDLE_HASH } from '@amable/booking/bundle';
import { CHECKOUT_LIVE_BUNDLE_HASH, CHECKOUT_WIDGET_BUNDLE_HASH } from '@amable/checkout/bundle';
import { FORMS_WIDGET_BUNDLE_HASH } from '@amable/forms/bundle';
import { VIDEO_BUNDLE_HASH } from '@amable/video-embed/bundle';
import { siteStub, tenantSitesStub } from '../analytics/rpc';
import { CHECKOUT_PERMISSIONS } from '../checkout/routes';
import type { Env } from '../env';
import { callCore, GatewayCallError, NO_CLIENT, type GatewayResult } from '../gateway';
import { escapeHtml } from '../public/http';
import { pageFonts } from './fonts';

/**
 * Landing pages as the public cache stores them (see ../public/origin.ts): the
 * answer depends only on the address, never on the visitor.
 */

/**
 * Fresh for a minute, then still served while a new copy is made, and for as
 * long when the core is down. Publishing empties it at once.
 */
const PAGE_CACHE = 'public, max-age=60, stale-while-revalidate=2592000, stale-if-error=2592000';

export function notFoundPage(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="robots" content="noindex"/><title>Page not found</title><style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;color:#334155;background:#f8fafc}main{text-align:center}h1{font-size:4rem;margin:0;color:#0f172a}</style></head><body><main><h1>404</h1><p>This page does not exist.</p></main></body></html>`;
  return new Response(html, {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'x-content-type-options': 'nosniff',
    },
  });
}

export function unavailable(error: unknown): Response {
  if (error instanceof GatewayCallError && error.body.status === 404) return notFoundPage();
  console.error('[pages] gateway call failed', error);
  return new Response('Service unavailable', {
    status: 503,
    headers: { 'cache-control': 'no-store' },
  });
}

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let binary = '';
  for (const b of new Uint8Array(digest)) binary += String.fromCharCode(b);
  return btoa(binary);
}

export interface TrackerSite {
  readonly id: string | null;
  /** A lookup failed: the answer may be wrong and is not worth keeping. */
  readonly degraded: boolean;
}

/**
 * Tracker site of a page: the page setting, else the tenant site whose
 * hostnames include the host, else the tenant's first site, else none.
 */
export async function trackerSite(
  env: Env,
  tenantId: string,
  explicit: string | null,
  host: string,
): Promise<TrackerSite> {
  if (explicit !== null) return { id: explicit, degraded: false };
  try {
    const ids = await tenantSitesStub(env.ANALYTICS, tenantId).indexList();
    // allSettled: one unreachable site DO must not drop the tracker from the page.
    const records = await Promise.allSettled(
      ids.map((id) => siteStub(env.ANALYTICS, id).getSite()),
    );
    const index = records.findIndex(
      (result) =>
        result.status === 'fulfilled' &&
        result.value !== null &&
        !result.value.deleted &&
        result.value.site.hostnames.some((h) => hostMatches(h.toLowerCase(), host)),
    );
    return {
      id: ids[index] ?? ids[0] ?? null,
      degraded: index === -1 && records.some((result) => result.status === 'rejected'),
    };
  } catch (error) {
    console.error('[pages] analytics site lookup failed', error);
    return { id: null, degraded: true };
  }
}

export interface PageAddress {
  readonly ref: GatewayTenantRef;
  /** Page host to resolve (null on `/p/<slug>` URLs). */
  readonly host: string | null;
  readonly path: string;
  /** Public URL of this page as requested (canonical fallback). */
  readonly url: string;
}

/** What can make a page answer old (see core/public/public-cache.ts). */
function cacheTags(tenantId: string, published: PublishedPage, address: PageAddress): string {
  const { page, moved } = published;
  const hosts = new Set([address.host, ...(moved === undefined ? [] : [page.host])]);
  return [
    `page:${page.id}`,
    `pages:${tenantId}`,
    // "Update pages" of a template renews exactly the copies that show it.
    ...(published.templates ?? []).map((id) => `tpl:${id}`),
    // A domain connected or removed decides where `/p/<slug>` leads.
    ...[...hosts].flatMap((host) => (host === null ? [] : [`host:${host}`])),
    // Another page can go live at the address this one left.
    ...(moved === undefined ? [] : [`addr:${tenantId}:${moved.from}`]),
  ].join(',');
}

/** `<status> <url>`: the answer only says where the page is now (see `movedAnswer`). */
export const PAGE_MOVED = 'x-page-moved';

/**
 * The page lives elsewhere. Copies hold complete answers only (see
 * ../public/copies.ts), so this is a 200 that `servePage` turns into a redirect;
 * the body does the same job for a release that does not know the header.
 */
function movedAnswer(to: string, address: PageAddress, tags: string): Response {
  // The workspace address comes back into use if the domain is removed: not permanent.
  const status = address.host === null ? 302 : 301;
  const href = escapeHtml(to);
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Page moved</title><meta http-equiv="refresh" content="0;url=${href}"/><link rel="canonical" href="${href}"/></head><body><a href="${href}">${href}</a></body></html>`,
    {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': PAGE_CACHE,
        // `moved`: how the copies tell a redirect from a page (see `remakeCopies`).
        'cache-tag': `${tags},moved`,
        'content-security-policy': "default-src 'none'",
        [PAGE_MOVED]: `${String(status)} ${to}`,
      },
    },
  );
}

/** The published page at an address, rendered. */
export async function pageResponse(env: Env, address: PageAddress): Promise<Response> {
  let resolved: GatewayResult<PagesGatewayOps['pages.resolve']['output']>;
  try {
    resolved = await callCore<PagesGatewayOps, 'pages.resolve'>(
      env,
      'pages.resolve',
      address.ref,
      NO_CLIENT,
      { host: address.host, path: address.path },
    );
  } catch (error) {
    return unavailable(error);
  }
  const { tenant, value: published } = resolved;
  const tags = cacheTags(tenant.id, published, address);
  if (published.moved?.to) return movedAnswer(published.moved.to, address, tags);
  // Reached through the `www.` twin of its host: the address of the page stays the one it was given.
  const twinOf =
    address.host !== null && published.page.host !== address.host ? published.page.host : null;
  // `?? []`: during an update the core may still run the previous release.
  const folderCode = published.folder_code ?? [];
  const [site, fonts] = await Promise.all([
    trackerSite(
      env,
      tenant.id,
      published.settings.analytics_site_id,
      published.page.host ?? new URL(address.url).hostname,
    ),
    pageFonts(published.document),
  ]);
  const { seo, settings } = published;
  const url = twinOf === null ? address.url : `https://${twinOf}${new URL(address.url).pathname}`;
  const rendered = renderBuilderPage(published.document, {
    mode: 'public',
    folderCode,
    ...(published.media === undefined ? {} : { images: published.media }),
    fonts,
    scriptVersions: {
      forms: FORMS_WIDGET_BUNDLE_HASH,
      booking: BOOKING_WIDGET_BUNDLE_HASH,
      checkout: CHECKOUT_WIDGET_BUNDLE_HASH,
      'checkout-live': CHECKOUT_LIVE_BUNDLE_HASH,
      video: VIDEO_BUNDLE_HASH,
    },
    tenantSlug: tenant.slug,
    pageId: published.page.id,
    mediaBaseUrl: `/m/${tenant.slug}/`,
    trackerSiteId: site.id,
    meta: {
      title: seo.title ?? published.page.title,
      ...(seo.description === null ? {} : { description: seo.description }),
      canonical: seo.canonical ?? url,
      url,
      ...(seo.og_image === null ? {} : { ogImage: seo.og_image }),
      noindex: seo.noindex,
      ...(settings.favicon === null ? {} : { favicon: settings.favicon }),
      lang: settings.lang ?? 'en',
      siteName: tenant.name,
    },
  });
  const scripts = [
    ...rendered.inlineScripts,
    ...(rendered.embeds.includes('video') ? [VIDEO_FRAME_SCRIPT] : []),
  ];
  const hashes = await Promise.all(scripts.map(sha256Base64));
  return new Response(rendered.html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': site.degraded ? 'no-store' : PAGE_CACHE,
      'cache-tag': tags,
      'content-security-policy': builderPageCsp(rendered, hashes),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      // A call to action of a video can open a checkout.
      ...(rendered.embeds.includes('checkout') || rendered.embeds.includes('video')
        ? { 'permissions-policy': CHECKOUT_PERMISSIONS }
        : {}),
      ...(seo.noindex ? { 'x-robots-tag': 'noindex' } : {}),
      // HTML pages are served as written, without our canonical tag.
      ...(twinOf === null || seo.canonical !== null ? {} : { link: `<${url}>; rel="canonical"` }),
    },
  });
}

/** sitemap.xml of a host (null = the `/p/<slug>` URLs). */
export async function sitemapResponse(
  env: Env,
  ref: GatewayTenantRef,
  host: string | null,
  base: string,
): Promise<Response> {
  let found: GatewayResult<PagesGatewayOps['pages.sitemap']['output']>;
  try {
    found = await callCore<PagesGatewayOps, 'pages.sitemap'>(env, 'pages.sitemap', ref, NO_CLIENT, {
      host,
    });
  } catch (error) {
    return unavailable(error);
  }
  const body = found.value.data
    .map(
      (u) =>
        `<url><loc>${escapeHtml((u.host && u.host !== host ? `https://${u.host}` : base) + u.path)}</loc><lastmod>${new Date(u.published_at).toISOString()}</lastmod></url>`,
    )
    .join('');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>`,
    {
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': 'public, max-age=300',
        'cache-tag': `sitemap:${found.tenant.id},pages:${found.tenant.id}`,
      },
    },
  );
}
