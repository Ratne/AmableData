import { acceptLanguageTags, resolvePublicLocale, type Locale } from '@amable/i18n/locale';
import {
  PORTAL_CONFIG_OP,
  PORTAL_STRINGS,
  type PortalConfig,
  type PortalGatewayOps,
} from '@amable/portal';
import { PORTAL_APP_BUNDLE_HASH } from '@amable/portal/bundle';
import type { Context } from 'hono';
import type { Env } from '../env';
import { callCore, GatewayCallError, NO_CLIENT } from '../gateway';
import type { EdgeHost } from '../public/hosts';
import { escapeHtml, inlineJson } from '../public/http';
import { portalRef } from './ref';

/**
 * `index.html` of the portal SPA, made by the edge for every page path: the
 * config comes inline (`inlineJson`), the app script carries a per-request
 * nonce (spec §5.2 CSP), nothing is cached and nothing may frame it.
 */

type Ctx = Context<{ Bindings: Env }>;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function shellCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "connect-src 'self'",
    'frame-src https://challenges.cloudflare.com',
    "font-src 'self' data:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Pages without scripts (not found, not available). */
const STATIC_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function htmlHeaders(csp: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex',
    'x-frame-options': 'DENY',
    // Not `no-referrer`: with it browsers send `Origin: null` on same-origin
    // POSTs, and the CSRF check needs the real origin.
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
    'content-security-policy': csp,
  };
}

const BASE_STYLE =
  'html,body{margin:0;background:#f6f7f9;color:#111827;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
  '.msg{box-sizing:border-box;max-width:520px;margin:64px auto;padding:32px;background:#fff;border-radius:14px;text-align:center}' +
  '.wrap{padding:0 16px}.msg a{color:#4338ca}';

function visitorLocale(c: Ctx): Locale {
  return resolvePublicLocale('auto', acceptLanguageTags(c.req.header('accept-language')));
}

/**
 * Page without the app (portal off, unknown path): text in the browser
 * language. A page not found links back to the courses when `base` (the
 * portal root, empty on the portal host) is given.
 */
export function portalMessage(
  c: Ctx,
  status: 404 | 503,
  kind: 'notFound' | 'unavailable',
  base: string | null = null,
): Response {
  const locale = visitorLocale(c);
  const s = PORTAL_STRINGS[locale];
  const title = kind === 'notFound' ? s.notFoundTitle : s.unavailableTitle;
  const text = kind === 'notFound' ? s.notFoundText : s.unavailableText;
  const back =
    kind === 'notFound' && base !== null
      ? `<p><a href="${escapeHtml(base)}/">${escapeHtml(s.backToCourses)}</a></p>`
      : '';
  const html = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>${BASE_STYLE}</style>
</head>
<body><div class="wrap"><div class="msg"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${back}</div></div></body>
</html>`;
  return new Response(c.req.method === 'HEAD' ? null : html, {
    status,
    headers: htmlHeaders(STATIC_CSP),
  });
}

function nonce(): string {
  let binary = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(16)))
    binary += String.fromCharCode(byte);
  return btoa(binary);
}

function shellHtml(config: PortalConfig, scriptNonce: string): string {
  const color = config.color !== null && COLOR_RE.test(config.color) ? config.color : null;
  const strings = PORTAL_STRINGS[config.locale];
  return `<!doctype html>
<html lang="${config.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(config.name)}</title>
<style>${color === null ? '' : `:root{--portal-primary:${color}}`}${BASE_STYLE}</style>
</head>
<body>
<div id="amable-portal"></div>
<script type="application/json" id="amable-portal-config">${inlineJson(config)}</script>
<noscript><p class="msg">${escapeHtml(strings.noScript)}</p></noscript>
<script nonce="${scriptNonce}" defer src="${escapeHtml(config.base)}/portal/assets/app.js?v=${PORTAL_APP_BUNDLE_HASH}"></script>
</body>
</html>`;
}

/** The SPA page: config from the core (404 page when the portal is off or not verified). */
export async function portalShell(c: Ctx, host: EdgeHost, base: string): Promise<Response> {
  let value: PortalGatewayOps[typeof PORTAL_CONFIG_OP]['output'];
  try {
    ({ value } = await callCore<PortalGatewayOps, typeof PORTAL_CONFIG_OP>(
      c.env,
      PORTAL_CONFIG_OP,
      portalRef(c, host),
      { ...NO_CLIENT, acceptLanguage: c.req.header('accept-language') ?? null },
      {},
    ));
  } catch (error) {
    if (error instanceof GatewayCallError && error.body.status === 404) {
      return portalMessage(c, 404, 'unavailable');
    }
    console.error('[portal] config failed', error);
    return portalMessage(c, 503, 'unavailable');
  }
  const scriptNonce = nonce();
  const html = shellHtml({ ...value, base }, scriptNonce);
  return new Response(c.req.method === 'HEAD' ? null : html, {
    headers: htmlHeaders(shellCsp(scriptNonce)),
  });
}
