import { hmacSha256, timingSafeEqual, toBase64Url, utf8 } from '@amable/auth';

/**
 * Signed addresses of the videos that only some websites may show. Signed and
 * checked by this worker alone:
 *
 *   ?e=<exp>&s=<sig>
 *   key = HMAC(EDGE_GATEWAY_SECRET, 'amable/video-embed/v1')
 *   sig = HMAC(key, 'v1|<tenantId>|<embedId>|<scope>|<exp>')
 *
 * `scope` is a version of the video (`<jobId>`: its files) or `page` (the
 * hosted page, opened in a frame of an allowed website: its own requests come
 * from our address). It stops other websites from using the addresses; who
 * copies one can play it until it expires.
 */

/** Long enough for a long video and some pauses; the player asks for a new one before the end. */
export const VIDEO_SIGNATURE_TTL_S = 4 * 3600;
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;

interface Signed {
  readonly tenantId: string;
  readonly embedId: string;
  readonly scope: string;
  /** Epoch seconds. */
  readonly exp: number;
}

const keys = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

async function signature(
  secret: string,
  { tenantId, embedId, scope, exp }: Signed,
): Promise<string> {
  let key = keys.get(secret);
  if (key === undefined) {
    key = hmacSha256(secret, 'amable/video-embed/v1');
    keys.set(secret, key);
  }
  return toBase64Url(
    await hmacSha256(await key, utf8(`v1|${tenantId}|${embedId}|${scope}|${String(exp)}`)),
  );
}

/** Query of a signed address: the same for every file of the version. */
export async function signedQuery(
  secret: string,
  facts: Omit<Signed, 'exp'>,
  nowMs: number,
): Promise<{ query: string; exp: number }> {
  const exp = Math.floor(nowMs / 1000) + VIDEO_SIGNATURE_TTL_S;
  return { query: `e=${String(exp)}&s=${await signature(secret, { ...facts, exp })}`, exp };
}

export async function validQuery(
  secret: string,
  facts: Omit<Signed, 'exp'>,
  query: URLSearchParams,
  nowMs: number,
): Promise<boolean> {
  const exp = query.get('e') ?? '';
  const sig = query.get('s') ?? '';
  if (!/^\d{1,12}$/.test(exp) || !SIG_RE.test(sig)) return false;
  const left = Number(exp) - nowMs / 1000;
  if (left < 0 || left > VIDEO_SIGNATURE_TTL_S + 60) return false;
  return timingSafeEqual(await signature(secret, { ...facts, exp: Number(exp) }), sig);
}
