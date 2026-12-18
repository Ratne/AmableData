import type { Env } from '../env';

/**
 * Last good answers kept in R2, behind the cache. Cloudflare's cache is per data
 * center: without these, the first visitor of every region would wait for the
 * core to wake up (seconds). Here only the very first answer is made while
 * someone waits; after that a copy is served and renewed behind the visit.
 */

const PREFIX = 'public-copies/';
/** R2 refuses longer keys; no real page has such an address. */
const MAX_KEY = 1024;
/** A copy older than this is renewed. Writes do not wait for it: they renew their copies at once. */
const RENEW_AFTER_MS = 5 * 60_000;
/** A change over many pages stops here; the copies left renew themselves behind their next visit. */
const REMAKE_BUDGET_MS = 15_000;
/** A copy being renewed is asked for again soon, to pick up the new one. */
const RENEWING_CACHE = 'public, max-age=10, stale-while-revalidate=2592000, stale-if-error=2592000';
/** Times a copy is made again when other changes are renewing it too. */
const REMAKE_TRIES = 5;

interface Copy {
  readonly headers: [string, string][];
  readonly body: string;
}

type Make = (request: Request) => Promise<Response>;

const copyKey = (request: Request): string => {
  const { pathname, search } = new URL(request.url);
  return PREFIX + encodeURIComponent(pathname + search);
};
const copyRequest = (key: string): Request =>
  new Request(`https://public-cache.internal${decodeURIComponent(key.slice(PREFIX.length))}`);

/** Worth keeping: a complete answer. Degraded ones are `no-store`. */
const storable = (response: Response): boolean =>
  response.status === 200 && (response.headers.get('cache-control') ?? '').startsWith('public');

/** `etag`: of the copy to replace, null when there was none. False: someone else wrote it meanwhile. */
async function write(
  bucket: R2Bucket,
  key: string,
  response: Response,
  etag: string | null,
): Promise<boolean> {
  const copy: Copy = { headers: [...response.headers], body: await response.text() };
  const written = await bucket.put(key, JSON.stringify(copy), {
    customMetadata: { made: String(Date.now()), tags: response.headers.get('cache-tag') ?? '' },
    onlyIf: etag === null ? new Headers({ 'if-none-match': '*' }) : { etagMatches: etag },
  });
  return written !== null;
}

/** Behind a visit. `etag`: a copy written meanwhile by a publish is newer than this answer. */
async function renew(bucket: R2Bucket, key: string, etag: string, made: Response): Promise<void> {
  if (storable(made)) return void (await write(bucket, key, made, etag));
  // Gone for good; anything else (core down, degraded) leaves the old copy online.
  if (made.status === 404) await bucket.delete(key);
}

export async function fromCopies(
  env: Env,
  request: Request,
  background: (task: Promise<unknown>) => void,
  make: Make,
): Promise<Response> {
  const bucket = env.FILES;
  const key = copyKey(request);
  if (bucket === undefined || key.length > MAX_KEY) return make(request);
  const quiet = (task: Promise<unknown>) =>
    background(task.catch((error: unknown) => console.error('[public copies]', error)));
  try {
    const stored = await bucket.get(key);
    if (stored !== null) {
      const { headers, body } = await stored.json<Copy>();
      const response = new Response(body, { headers });
      if (Date.now() - Number(stored.customMetadata?.['made']) > RENEW_AFTER_MS) {
        response.headers.set('cache-control', RENEWING_CACHE);
        quiet(make(request).then((made) => renew(bucket, key, stored.etag, made)));
      }
      return response;
    }
  } catch (error) {
    console.error('[public copies] read failed', error);
  }
  const made = await make(request);
  // Only if still absent: a publish may have written a newer one meanwhile.
  if (storable(made)) quiet(write(bucket, key, made.clone(), null));
  return made;
}

/**
 * Makes again, now, every copy with one of the tags, plus the requests given.
 * `keepOld`: what cannot be made now stays as it was (a style change over many
 * pages). Otherwise it is removed: withdrawn content must not stay online. An old
 * redirect never stays: together with a new one it could be a loop.
 */
export async function remakeCopies(
  env: Env,
  tags: readonly string[],
  requests: readonly Request[],
  make: Make,
  keepOld: boolean,
): Promise<void> {
  const bucket = env.FILES;
  if (bucket === undefined) return;
  const deadline = Date.now() + REMAKE_BUDGET_MS;
  const keys = new Set(requests.map(copyKey));
  const redirects = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({
      prefix: PREFIX,
      include: ['customMetadata'],
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const { key, customMetadata } of page.objects) {
      const own = (customMetadata?.['tags'] ?? '').split(',');
      if (!own.some((tag) => tags.includes(tag))) continue;
      keys.add(key);
      if (own.includes('moved')) redirects.add(key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);

  const remake = async (key: string): Promise<void> => {
    // Two changes in a row: the first one must not write last what it read before the second.
    for (let tries = 0; tries < REMAKE_TRIES; tries += 1) {
      const etag = (await bucket.head(key))?.etag ?? null;
      const made = await make(copyRequest(key)).catch(() => null);
      if (made === null || !storable(made)) {
        if (!keepOld || redirects.has(key) || made?.status === 404) await bucket.delete(key);
        return;
      }
      if (await write(bucket, key, made, etag)) return;
    }
  };
  const queue = [...keys];
  const worker = async (): Promise<void> => {
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
      if (!keepOld || Date.now() <= deadline) await remake(key);
      else if (redirects.has(key)) await bucket.delete(key);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}
