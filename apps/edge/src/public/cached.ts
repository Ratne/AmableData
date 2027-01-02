import type { PublicCacheChange } from '@amable/api-types';
import type { Context } from 'hono';
import type { Env } from '../env';
import { publicOrigin } from './origin';

/**
 * Client of the public cache. Cloudflare answers calls to the `PublicCache`
 * entrypoint from its cache, in front of the code (wrangler `exports`).
 *
 * The cache key is the path and the query of the request, WITHOUT the hostname.
 * One worker serves the sites of many workspaces, so the key has to say whose
 * answer it is: `cacheKey` is the only way to build it. Nothing else of the
 * visitor's request is passed on (query, cookies, headers).
 */

type CacheKind =
  | 'page'
  | 'sitemap'
  | 'media'
  | 'font'
  | 'form'
  | 'host'
  | 'video'
  | 'video-gallery'
  | 'video-caption'
  | 'video-file';
/** Files, forms and videos carry the workspace in their path, fonts are the same for all: one copy for every host. */
const ANY_HOST: ReadonlySet<CacheKind> = new Set([
  'media',
  'form',
  'font',
  'video',
  'video-gallery',
  'video-caption',
  'video-file',
]);

/** The entrypoint as `ctx.exports` exposes it. */
interface PublicCacheStub {
  fetch(request: Request): Promise<Response>;
  refresh(change: PublicCacheChange): Promise<boolean>;
}

/**
 * `address` is the public URL of what is asked: host and path, never the visitor's query.
 * `variant` is the version of an image, chosen by us from a closed list.
 */
export function cacheKey(kind: CacheKind, address: string, variant = ''): Request {
  const { origin, pathname } = new URL(address);
  const site = ANY_HOST.has(kind) ? 'https://any.internal' : origin;
  return new Request(
    `https://public-cache.internal/${kind}?url=${encodeURIComponent(site + pathname)}${variant && `&variant=${variant}`}`,
  );
}

/** Undefined in tests and wherever the runtime does not expose the worker's own entrypoints. */
export function publicCacheStub(ctx: unknown): PublicCacheStub | undefined {
  return (ctx as { exports?: { PublicCache?: PublicCacheStub } } | undefined)?.exports?.PublicCache;
}

function executionCtx(c: Context<{ Bindings: Env }>): Context['executionCtx'] | undefined {
  try {
    return c.executionCtx;
  } catch {
    // No execution context (tests): background work still runs.
    return undefined;
  }
}

/** The answer from the cache, or made now when there is no cache. */
export async function fromPublicCache(
  c: Context<{ Bindings: Env }>,
  kind: CacheKind,
  address: string = c.req.url,
  variant = '',
): Promise<Response> {
  const request = cacheKey(kind, address, variant);
  const ctx = executionCtx(c);
  const stub = publicCacheStub(ctx);
  const hit = await (stub === undefined
    ? publicOrigin(request, c.env, (task) => ctx?.waitUntil(task))
    : stub.fetch(request));
  const response = new Response(hit.body, hit);
  // Ours, not the visitor's: `age` would count against the shorter life in the browser.
  for (const name of ['cache-tag', 'age', 'cf-cache-status']) response.headers.delete(name);
  return response;
}
