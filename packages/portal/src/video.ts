import { hmacSha256, timingSafeEqual, toBase64Url, utf8 } from '@amable/auth';

/**
 * Signed video URLs of the portal (spec §4.7). The core signs, the edge checks
 * without calling the core:
 *
 *   /v/<videoId>/<file>?p=<jobId>&e=<exp>&s=<sig>
 *   kVideo = HMAC(EDGE_GATEWAY_SECRET, 'amable/video-url/v1')
 *   sig    = HMAC(kVideo, 'v1|<tenantId>|<videoId>|hls/<jobId>|<exp>|<sha256(session token)>')
 *
 * The tenant comes from the host lookup of the edge, the session from the
 * `__Host-psid` cookie: a URL copied to another browser or another portal
 * does not play. Revocation (logout, a tag removed) takes effect within the
 * TTL of the URLs already handed out.
 *
 * Fallback for the browsers that play HLS themselves (iPhones before iOS
 * 17.1: no Media Source, the native player may not send the cookie), asked by
 * the app with `?hls=native` on the lesson: no session in the signature, a
 * shorter life (`VIDEO_URL_NATIVE_TTL_S`), `n=1` in the query:
 *
 *   /v/<videoId>/<file>?p=<jobId>&e=<exp>&n=1&s=<sig>
 *   sig    = HMAC(kVideo, 'v1n|<tenantId>|<videoId>|hls/<jobId>|<exp>')
 *
 * Still bound to the tenant (host), the video and the job; anyone holding such
 * a URL can play it on that portal until it expires.
 */

/** Life of a signed URL; the lesson op hands out fresh ones. */
export const VIDEO_URL_TTL_S = 2 * 3600;
/** Life of a fallback URL (`v1n`, not bound to the cookie): at most 1 hour (spec §4.7). */
export const VIDEO_URL_NATIVE_TTL_S = 3600;
/** Clock skew tolerated between the core that signs and the edge that checks. */
export const VIDEO_URL_SKEW_S = 60;
export const VIDEO_ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const VIDEO_EXP_RE = /^\d{1,12}$/;
export const VIDEO_SIG_RE = /^[A-Za-z0-9_-]{43}$/;
const SESSION_HASH_RE = /^[0-9a-f]{64}$/;

export interface VideoUrlFacts {
  readonly tenantId: string;
  readonly videoId: string;
  /** The job of the HLS prefix (`hls/<jobId>`). */
  readonly jobId: string;
  /** Epoch seconds. */
  readonly exp: number;
  /** SHA-256 hex of the session token; `null` for a fallback URL (`v1n`, native HLS). */
  readonly sessionHash: string | null;
}

const keys = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

function videoKey(secret: string): Promise<Uint8Array<ArrayBuffer>> {
  let key = keys.get(secret);
  if (key === undefined) {
    key = hmacSha256(secret, 'amable/video-url/v1');
    keys.set(secret, key);
  }
  return key;
}

export function videoSignedMessage(facts: VideoUrlFacts): string {
  const signed = `${facts.tenantId}|${facts.videoId}|hls/${facts.jobId}|${String(facts.exp)}`;
  return facts.sessionHash === null ? `v1n|${signed}` : `v1|${signed}|${facts.sessionHash}`;
}

export async function signVideoUrl(secret: string, facts: VideoUrlFacts): Promise<string> {
  return toBase64Url(await hmacSha256(await videoKey(secret), utf8(videoSignedMessage(facts))));
}

/** Query string of a signed URL (the same for every file of one video job); `n=1`: fallback URL. */
export function videoQuery(jobId: string, exp: number, sig: string, native = false): string {
  return `p=${jobId}&e=${String(exp)}${native ? '&n=1' : ''}&s=${sig}`;
}

/**
 * Checks a signature: expiry in the past or further than the TTL of its kind
 * (plus skew) in the future is refused before any HMAC; then a constant-time
 * comparison.
 */
export async function verifyVideoUrl(
  secret: string,
  facts: VideoUrlFacts,
  sig: string,
  nowS: number,
): Promise<boolean> {
  const ttl = facts.sessionHash === null ? VIDEO_URL_NATIVE_TTL_S : VIDEO_URL_TTL_S;
  if (!Number.isSafeInteger(facts.exp) || facts.exp < nowS) return false;
  if (facts.exp > nowS + ttl + VIDEO_URL_SKEW_S) return false;
  if (!VIDEO_SIG_RE.test(sig)) return false;
  if (facts.sessionHash !== null && !SESSION_HASH_RE.test(facts.sessionHash)) return false;
  return timingSafeEqual(await signVideoUrl(secret, facts), sig);
}
