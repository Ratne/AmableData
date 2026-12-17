import { COURSE_HLS_FILE_RE } from '@amable/api-types';
import { sha256Hex } from '@amable/auth';
import {
  hlsContentType,
  PORTAL_SESSION_COOKIE,
  PORTAL_TOKEN_RE,
  rangedObject,
  rewritePlaylist,
  VIDEO_EXP_RE,
  VIDEO_ID_RE,
  VIDEO_SIG_RE,
  verifyVideoUrl,
  videoQuery,
} from '@amable/portal';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Env } from '../env';
import { reportEdgeError } from '../errors';
import { gatewaySecret } from '../gateway';
import type { EdgeHost } from '../public/hosts';

/**
 * `GET /v/<videoId>/<file>?p=<jobId>&e=<exp>&s=<sig>` on the portal host
 * (spec §4.7): the HLS files of a lesson video, straight from R2, checked
 * here without calling the core. The signature binds the tenant (from the
 * host lookup, never from the URL), the video, the job, the expiry and the
 * session of the `__Host-psid` cookie. With `n=1` it is the fallback of the
 * native HLS players (`v1n`): no cookie needed, 1 hour at most. The R2 key is
 * built only from those validated parts; the original upload is never
 * reachable. Playlists get the same query on every (validated, relative) URI;
 * any other URI is a 502.
 */

type Ctx = Context<{ Bindings: Env }>;

const PATH_RE = /^\/v\/([^/]+)\/([^/]+)$/;

function refuse(status: 403 | 404 | 405 | 502 | 503): Response {
  const text = {
    403: 'Forbidden',
    404: 'Not found',
    405: 'Method not allowed',
    502: 'Bad gateway',
    503: 'Service unavailable',
  }[status];
  return new Response(text, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...(status === 405 ? { allow: 'GET, HEAD' } : {}),
    },
  });
}

function waitUntil(c: Ctx, task: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // No execution context (tests): the task still runs.
  }
}

export async function serveVideo(c: Ctx, host: EdgeHost, path: string): Promise<Response> {
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD') return refuse(405);
  const match = PATH_RE.exec(path);
  const videoId = match?.[1] ?? '';
  const file = match?.[2] ?? '';
  if (!VIDEO_ID_RE.test(videoId) || !COURSE_HLS_FILE_RE.test(file)) return refuse(404);
  const query = new URL(c.req.url).searchParams;
  const jobId = query.get('p') ?? '';
  const exp = query.get('e') ?? '';
  const sig = query.get('s') ?? '';
  const native = query.get('n');
  const cookie = getCookie(c, PORTAL_SESSION_COOKIE) ?? '';
  if (
    !VIDEO_ID_RE.test(jobId) ||
    !VIDEO_EXP_RE.test(exp) ||
    !VIDEO_SIG_RE.test(sig) ||
    (native === null ? !PORTAL_TOKEN_RE.test(cookie) : native !== '1') ||
    host.tenantId === ''
  ) {
    return refuse(403);
  }
  const bucket = c.env.FILES;
  let secret: string;
  try {
    secret = gatewaySecret(c.env);
  } catch {
    return refuse(503);
  }
  if (bucket === undefined) return refuse(503);
  const valid = await verifyVideoUrl(
    secret,
    {
      tenantId: host.tenantId,
      videoId,
      jobId,
      exp: Number(exp),
      sessionHash: native === null ? await sha256Hex(cookie) : null,
    },
    sig,
    Math.floor(Date.now() / 1000),
  );
  if (!valid) return refuse(403);

  const key = `tenants/${host.tenantId}/courses/videos/${videoId}/hls/${jobId}/${file}`;
  const headers = {
    'content-type': hlsContentType(file),
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=3600',
  };
  if (file.endsWith('.m3u8')) {
    const object = await bucket.get(key);
    if (object === null) return refuse(404);
    const signed = videoQuery(jobId, Number(exp), sig, native !== null);
    const playlist = rewritePlaylist(await object.text(), (name) => `${name}?${signed}`);
    if (playlist === null) {
      waitUntil(
        c,
        reportEdgeError(
          c.env,
          new Error(`invalid URI in the playlist ${file} of video ${videoId}`),
          {
            source: 'edge',
            module: 'portal',
            route: '/v/:video/:file',
          },
        ),
      );
      return refuse(502);
    }
    return new Response(method === 'HEAD' ? null : playlist, { headers });
  }
  // Segments support Range (seeking, Safari); the poster is sent whole.
  const range = file.endsWith('.ts') ? c.req.header('range') : undefined;
  const whole = { ...headers, 'accept-ranges': 'bytes' };
  if (method === 'GET' && (range === undefined || range === '')) {
    // The usual case (hls.js loads whole segments): one R2 read, the size comes with it.
    const object = await bucket.get(key);
    if (object === null) return refuse(404);
    return new Response(object.body, {
      headers: { ...whole, 'content-length': String(object.size) },
    });
  }
  const head = await bucket.head(key);
  if (head === null) return refuse(404);
  if (method === 'HEAD') {
    return new Response(null, { headers: { ...whole, 'content-length': String(head.size) } });
  }
  return rangedObject(bucket, key, head.size, range, headers);
}
