import { fromBase64Url, hmacSha256, sha256Hex, timingSafeEqual, toBase64Url } from '@amable/auth';
import {
  completeSignedUploadSchema,
  COURSE_UPLOAD_LINK_TTL_MS,
  MEDIA_PART_BYTES,
  type CourseFileRole,
} from '@amable/api-types';
import type { Context } from 'hono';
import { enforceLimit } from '../auth/helpers';
import { RATE_RULES } from '../auth/rate-limit';
import { createCrmRouter } from '../crm/api/core';
import type { Env } from '../env';
import { appOrigin, HttpError, type AppEnv } from '../middleware';
import { completeFileUpload, fileKey } from './files-api';
import { actorIo, deferOf, type MediaActor } from './media-io';
import { sourceView } from '../videos/sources';
import { VIDEO_DOMAINS } from './transcode/domains';
import { completeVideoUpload, detail, dropVideoParts, uploadingVideo } from './videos-api';

/**
 * Signed upload links of videos and lesson files, for agents with a shell
 * (curl): `PUT <prefix>/<token>/parts/<n>`, `POST <prefix>/<token>/complete`,
 * `DELETE <prefix>/<token>`, outside the session, API key and CSRF guards.
 * The token is stateless: its claims (tenant, video or file, R2 upload id,
 * size, expiry ≤ 24 h, who asked for it) are signed with an HMAC key derived
 * from `AUTH_ENCRYPTION_KEY`, so it authorizes only the parts, completion and
 * cancellation of that one upload. A completed or cancelled upload refuses
 * new parts (R2 forgets its upload id); the completion then runs exactly the
 * browser code (`completeVideoUpload` / `completeFileUpload`).
 */

export const UPLOAD_LINK_PREFIX = '/api/course-uploads';

/** Claims of an upload link (short keys: the token travels in URLs). */
interface UploadClaims {
  v: 1;
  /** Tenant id. */
  t: string;
  /** Lesson video, lesson file, or version of a video of the videos module. */
  k: 'video' | 'file' | 'version';
  /** Video or version id, or `<file id>.<ext>` of a lesson file. */
  i: string;
  /** Lesson id, or video id of a version. */
  l: string;
  /** R2 multipart upload id. */
  u: string;
  /** Size of the file and of each part. */
  s: number;
  p: number;
  /** Expiry, epoch ms. */
  e: number;
  a: MediaActor;
  /** Lesson file: name, role, locale. */
  f?: { n: string; r: CourseFileRole; lc: string | null };
}

const DEV_SECRET = 'amable-dev-course-upload-links-not-a-secret';

async function linkKey(
  env: Pick<Env, 'AUTH_ENCRYPTION_KEY' | 'ENVIRONMENT'>,
): Promise<Uint8Array<ArrayBuffer>> {
  const base = env.AUTH_ENCRYPTION_KEY;
  if (base !== undefined && base !== '') return hmacSha256(base, 'course-upload-links/v1');
  if (env.ENVIRONMENT === 'dev' || env.ENVIRONMENT === 'test')
    return hmacSha256(DEV_SECRET, 'course-upload-links/v1');
  throw new HttpError(503, 'upload_links_unavailable', {
    message: 'AUTH_ENCRYPTION_KEY is not configured',
  });
}

const encoder = new TextEncoder();

async function signClaims(env: Env, claims: UploadClaims): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const signature = toBase64Url(await hmacSha256(await linkKey(env), payload));
  return `${payload}.${signature}`;
}

async function verifyToken(env: Env, token: string, now: number): Promise<UploadClaims> {
  const invalid = () =>
    new HttpError(401, 'upload_link_invalid', { message: 'this upload link is not valid' });
  const [payload, signature, extra] = token.split('.');
  if (payload === undefined || signature === undefined || extra !== undefined) throw invalid();
  const expected = toBase64Url(await hmacSha256(await linkKey(env), payload));
  if (!timingSafeEqual(expected, signature)) throw invalid();
  let claims: UploadClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as UploadClaims;
  } catch {
    throw invalid();
  }
  if (claims.v !== 1) throw invalid();
  if (claims.e <= now) {
    throw new HttpError(401, 'upload_link_expired', {
      message: 'this upload link expired: ask for a new one',
    });
  }
  return claims;
}

/** What the routes that issue a link answer (same fields for videos and files). */
export interface UploadLink {
  upload_url_template: string;
  part_size: number;
  parts: number;
  complete_url: string;
  abort_url: string;
  expires_at: string;
  curl: string;
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Signs a link for an upload just started (R2 multipart upload id known) and
 * builds its URLs and a shell example. The token is never stored nor audited.
 */
export async function issueUploadLink(
  c: Context<AppEnv>,
  input: Omit<UploadClaims, 'v' | 'e' | 'p'>,
  filename: string,
): Promise<UploadLink> {
  const expires = Date.now() + COURSE_UPLOAD_LINK_TTL_MS;
  const token = await signClaims(c.env, { v: 1, ...input, p: MEDIA_PART_BYTES, e: expires });
  const base = `${appOrigin(c).replace(/\/+$/, '')}${UPLOAD_LINK_PREFIX}/${token}`;
  const parts = Math.ceil(input.s / MEDIA_PART_BYTES);
  // No inline comments: an interactive zsh (no `interactivecomments`) would run them.
  const curl = [
    `F=${shellQuote(`./${filename.replace(/^.*[\\/]/, '')}`)}`,
    ': > parts.jsonl',
    'ok=1',
    `for i in $(seq 1 ${String(parts)}); do`,
    `  dd if="$F" bs=${String(MEDIA_PART_BYTES)} skip=$((i-1)) count=1 2>/dev/null | curl -sSf -X PUT -H 'content-type: application/octet-stream' --data-binary @- "${base}/parts/$i" >> parts.jsonl || { echo "part $i failed"; ok=0; break; }`,
    '  echo >> parts.jsonl',
    'done',
    // Completes only with every part: after a failure the same link takes them again.
    `if [ "$ok" = 1 ]; then curl -sSf -X POST -H 'content-type: application/json' --data "{\\"parts\\":[$(paste -sd, parts.jsonl)]}" '${base}/complete'; else echo 'not completed: run the script again (the link works until it expires)'; fi`,
  ].join('\n');
  return {
    upload_url_template: `${base}/parts/{part}`,
    part_size: MEDIA_PART_BYTES,
    parts,
    complete_url: `${base}/complete`,
    abort_url: base,
    expires_at: new Date(expires).toISOString(),
    curl,
  };
}

/** Claims of the link, rate limited per upload (like an API key). */
async function claimsOf(c: Context<AppEnv>): Promise<UploadClaims> {
  const claims = await verifyToken(c.env, c.req.param('token') ?? '', Date.now());
  await enforceLimit(
    c.get('services').apiLimiter,
    RATE_RULES.apiKey,
    `course-upload:${await sha256Hex(`${claims.t}:${claims.i}`)}`,
  );
  return claims;
}

const goneUpload = () =>
  new HttpError(409, 'upload_not_found', {
    message: 'this upload is complete, cancelled or replaced',
  });

/** Module of the video of a link, null for a lesson file. */
const domainOf = ({ k }: UploadClaims) =>
  k === 'file' ? null : k === 'version' ? VIDEO_DOMAINS.video : VIDEO_DOMAINS.course;

const ioOf = (c: Context<AppEnv>, claims: UploadClaims) =>
  actorIo(c.env, claims.t, claims.a, deferOf(c));

/** Bytes part `part` (1-based) must have; null when it is not part of the upload. */
function partLength(claims: UploadClaims, part: number): number | null {
  const parts = Math.ceil(claims.s / claims.p);
  if (!Number.isInteger(part) || part < 1 || part > parts) return null;
  return part < parts ? claims.p : claims.s - (parts - 1) * claims.p;
}

/** Routes of the signed links, mounted at `/api/course-uploads` (CSRF exempt, no session). */
export const uploadLinkRoutes = createCrmRouter();

uploadLinkRoutes.put('/:token/parts/:part', async (c) => {
  const claims = await claimsOf(c);
  const part = Number(c.req.param('part'));
  const expected = partLength(claims, part);
  if (expected === null) {
    return c.json({ error: 'invalid_part', message: 'no such part in this upload' }, 422);
  }
  // A finished, cancelled or replaced upload answers 409 whatever is sent.
  const io = ioOf(c, claims);
  let key: string;
  const domain = domainOf(claims);
  if (domain !== null) {
    key = (await uploadingVideo(io, domain, claims.i)).source_key;
  } else {
    if ((await io.crm('courses.files.byId', { id: claims.i.slice(0, 26) })) !== null)
      throw goneUpload();
    key = fileKey(claims.t, claims.i);
  }
  const header = c.req.header('content-length');
  if (header === undefined || !/^\d+$/.test(header)) {
    return c.json({ error: 'length_required', message: 'send the part with Content-Length' }, 411);
  }
  const wrong = () =>
    c.json(
      {
        error: Number(header) > expected ? 'payload_too_large' : 'wrong_part_size',
        message: `part ${String(part)} must have exactly ${String(expected)} bytes`,
      },
      Number(header) > expected ? 413 : 400,
    );
  if (Number(header) !== expected) return wrong();
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength !== expected) return wrong();
  const sent = await c.env.FILES.resumeMultipartUpload(key, claims.u)
    .uploadPart(part, bytes)
    .catch(() => {
      throw goneUpload();
    });
  return c.json({ part: sent.partNumber, etag: sent.etag }, 200);
});

uploadLinkRoutes.post('/:token/complete', async (c) => {
  const claims = await claimsOf(c);
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  const body = completeSignedUploadSchema.safeParse(raw);
  if (!body.success) {
    return c.json(
      { error: 'validation_failed', message: 'send {"parts": [{"part": 1, "etag": "…"}, …]}' },
      422,
    );
  }
  // Every part of the signed size, once: R2 would join a subset into a truncated file.
  const parts = Math.ceil(claims.s / claims.p);
  const sent = new Set(body.data.parts.map(({ part }) => part));
  if (
    body.data.parts.length !== parts ||
    sent.size !== parts ||
    [...sent].some((part) => partLength(claims, part) === null)
  ) {
    return c.json(
      {
        error: 'incomplete_upload',
        message: `send every part from 1 to ${String(parts)}, then complete`,
      },
      422,
    );
  }
  const io = ioOf(c, claims);
  const via = { via: 'upload_link' };
  const domain = domainOf(claims);
  if (domain !== null) {
    const done = await completeVideoUpload(io, domain, claims.i, claims.u, body.data.parts, via);
    if (done.refused !== null) {
      const { status, error, message } = done.refused;
      return c.json({ error, message }, status);
    }
    const video = done.video;
    return c.json('lesson_id' in video ? detail(c, video) : sourceView(video), 200);
  }
  const file = claims.f;
  if (file === undefined)
    throw new HttpError(401, 'upload_link_invalid', { message: 'this upload link is not valid' });
  return c.json(
    await completeFileUpload(
      io,
      {
        lesson_id: claims.l,
        upload: claims.i,
        upload_id: claims.u,
        parts: body.data.parts,
        filename: file.n,
        role: file.r,
        locale: file.lc,
      },
      via,
    ),
    201,
  );
});

uploadLinkRoutes.delete('/:token', async (c) => {
  const claims = await claimsOf(c);
  const io = ioOf(c, claims);
  const domain = domainOf(claims);
  if (domain !== null) {
    const video = await uploadingVideo(io, domain, claims.i);
    await dropVideoParts(c, video.source_key, claims.u);
    const result = await io.crm(domain.ops.abortUpload, { id: video.id });
    await io.audit(`${domain.audit}_upload_cancelled`, video.id, { via: 'upload_link' });
    return c.json(result, 200);
  }
  if ((await io.crm('courses.files.byId', { id: claims.i.slice(0, 26) })) !== null) {
    throw goneUpload();
  }
  await c.env.FILES.resumeMultipartUpload(fileKey(claims.t, claims.i), claims.u)
    .abort()
    .catch(() => undefined);
  return c.json({ id: claims.i, deleted: true as const }, 200);
});
