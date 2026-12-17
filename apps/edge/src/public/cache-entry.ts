import type { PublicCacheChange } from '@amable/api-types';
import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from '../env';
import { cacheKey } from './cached';
import { remakeCopies } from './copies';
import { makeAnswer, publicOrigin } from './origin';

/** Cloudflare accepts few purges a minute per account (5, with a reserve of 25). */
const PURGE_RETRY_MS = [0, 3_000, 10_000];

async function retried(purge: () => Promise<CachePurgeResult>): Promise<boolean> {
  for (const wait of PURGE_RETRY_MS) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const result = await purge().catch((error: unknown) => ({ success: false, errors: [error] }));
    if (result.success) return true;
    console.error('[public cache] purge refused', JSON.stringify(result.errors));
  }
  return false;
}

/**
 * The only entrypoint with a cache in front (wrangler `exports.PublicCache`).
 * The default one must never have it: the key ignores the hostname, and one
 * worker serves many sites.
 */
export class PublicCache extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return publicOrigin(request, this.env, (task) => this.ctx.waitUntil(task));
  }

  /**
   * After a change: first the copies in R2, then the cache in front of them, so
   * that the next visitor already gets the new version. A purge only reaches
   * what its own entrypoint stored, so it runs here. False when either failed.
   */
  async refresh({ purge, warm }: PublicCacheChange): Promise<boolean> {
    // The host answer of a published page is made with it: the request of a
    // visitor needs both, and a failed host lookup is a 503 (dedicated hosts
    // fail closed), so a page must not stay online without its host answer.
    const hosts = [...new Set(warm.map((url) => new URL(url).origin))];
    const copies = await remakeCopies(
      this.env,
      purge,
      [
        ...warm.map((url) => cacheKey('page', url)),
        ...hosts.map((origin) => cacheKey('host', `${origin}/`)),
      ],
      (request) => makeAnswer(request, this.env),
      purge.every((tag) => tag.startsWith('pages:')),
    ).then(
      () => true,
      (error: unknown) => {
        console.error('[public cache] copies not renewed', error);
        return false;
      },
    );
    // No cache in front (older installer, local dev): nothing to empty.
    const cache = (this.ctx as { cache?: CacheContext }).cache;
    const front = cache === undefined ? true : await retried(() => cache.purge({ tags: [...purge] }));
    return copies && front;
  }
}
