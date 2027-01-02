import {
  COURSE_HLS_FILE_RE,
  hostMatches,
  VIDEO_EMBED_ID_RE,
  VIDEO_EVENTS_MAX_BYTES,
  videoEventsBodySchema,
  type VideoDelivery,
  type VideoPublicConfig,
  type VideosGatewayOps,
} from '@amable/api-types';
import { hlsContentType, rangedObject, rewritePlaylist } from '@amable/portal';
import {
  VIDEO_BUNDLE,
  VIDEO_BUNDLE_HASH,
  VIDEO_HLS_BUNDLE,
  VIDEO_HLS_BUNDLE_HASH,
} from '@amable/video-embed/bundle';
import { Hono, type Context } from 'hono';
import type { Env } from '../env';
import { reportEdgeError } from '../errors';
import { callCore, clientInfo, gatewaySecret } from '../gateway';
import { fromPublicCache } from '../public/cached';
import {
  CROSS_ORIGIN_BUNDLE,
  escapeHtml,
  jsonResponders,
  OPEN_CORS,
  readBoundedText,
  serveBundle,
} from '../public/http';
import { signedQuery, validQuery } from './sign';

/**
 * Public side of the videos module, on every host of the edge:
 * - `GET /video.js`: the player for any page; `/video-hls.js`: its HLS engine, loaded when a video starts;
 * - `GET /vd/:slug/:embedId`: page with only the player (iframes, direct links);
 * - `GET …/config`, `/hls/:jobId/:file`, `/poster.jpg`, `/captions/:file`, `POST …/events`;
 * - `GET /vd/:slug/gallery/:embedId`.
 * What a video is comes from the public cache (`videos.delivery`, emptied by
 * every change); expiry, allowed websites and signatures are checked here on
 * every request. Files come from R2, never the original upload.
 */
export const videoEdgeRoutes = new Hono<{ Bindings: Env }>();

type Ctx = Context<{ Bindings: Env }>;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const JOB_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CAPTION_RE = /^([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)\.vtt$/;
/** The player asks for a new signature this long before the old one ends. */
const RENEW_BEFORE_MS = 5 * 60_000;

const { errorJson, okJson, fromGatewayError } = jsonResponders(
  'video',
  'video service unavailable',
  OPEN_CORS,
);
const notFound = () => errorJson(404, 'not_found', 'video not found');

/** The video of the address, or the answer to give instead. */
async function videoOf(
  c: Ctx,
): Promise<{ slug: string; video: VideoDelivery } | { response: Response }> {
  const slug = (c.req.param('slug') ?? '').toLowerCase();
  const embedId = c.req.param('embedId') ?? '';
  if (!SLUG_RE.test(slug) || !VIDEO_EMBED_ID_RE.test(embedId)) return { response: notFound() };
  const answer = await fromPublicCache(
    c,
    'video',
    `${new URL(c.req.url).origin}/vd/${slug}/${embedId}`,
  );
  if (!answer.ok) return { response: errorJson(503, 'unavailable', 'video service unavailable') };
  const video = (await answer.json()) as VideoDelivery | null;
  return video === null ? { response: notFound() } : { slug, video };
}

const expired = ({ expiry }: VideoDelivery): boolean =>
  expiry.at !== null && expiry.at <= Date.now();

/** Page that asks, from what the browser says; null when it says nothing. */
function askingPage(c: Ctx): URL | null {
  for (const value of [c.req.header('origin'), c.req.header('referer')]) {
    try {
      if (value !== undefined && value !== 'null') return new URL(value);
    } catch {
      // Not an address: the next one.
    }
  }
  return null;
}

const ours = (c: Ctx, page: URL): boolean => page.host === new URL(c.req.url).host;

/**
 * Whether the page may show a video limited to some websites. Landing pages of
 * the workspace are always allowed, on its domains and at `/p/<slug>`: the edge
 * also serves the pages of other workspaces. Our hosted page carries a
 * signature, given only inside a frame of an allowed website.
 */
async function websiteAllowed(c: Ctx, slug: string, video: VideoDelivery): Promise<boolean> {
  if (video.allowedDomains.length === 0) return true;
  const page = askingPage(c);
  if (page === null) return false;
  const host = page.hostname.toLowerCase();
  if (video.allowedDomains.some((domain) => hostMatches(domain, host))) return true;
  // `Origin` has no path: our own pages are told apart by the `Referer`.
  const path = ours(c, page) ? referrerPath(c) : null;
  const [, area, workspace] = path?.split('/') ?? [];
  if (area === 'p') return workspace === slug;
  if (area !== 'vd') return video.ownDomains.includes(host);
  return validQuery(
    gatewaySecret(c.env),
    { tenantId: video.tenantId, embedId: video.embedId, scope: 'page' },
    new URL(c.req.url).searchParams,
    Date.now(),
  );
}

function referrerPath(c: Ctx): string | null {
  try {
    const referrer = new URL(c.req.header('referer') ?? '');
    return ours(c, referrer) ? referrer.pathname : null;
  } catch {
    return null;
  }
}

const refusedWebsite = () =>
  errorJson(403, 'domain_not_allowed', 'this video cannot be shown on this website');

// ------------------------------------------------------------------- scripts

videoEdgeRoutes.get('/video.js', (c) =>
  serveBundle(c, VIDEO_BUNDLE, VIDEO_BUNDLE_HASH, CROSS_ORIGIN_BUNDLE),
);
videoEdgeRoutes.get('/video-hls.js', (c) =>
  serveBundle(c, VIDEO_HLS_BUNDLE, VIDEO_HLS_BUNDLE_HASH, CROSS_ORIGIN_BUNDLE),
);

// ------------------------------------------------------------------- gallery

videoEdgeRoutes.get('/vd/:slug/gallery/:embedId', async (c) => {
  const slug = c.req.param('slug').toLowerCase();
  const embedId = c.req.param('embedId');
  if (!SLUG_RE.test(slug) || !VIDEO_EMBED_ID_RE.test(embedId)) return notFound();
  const answer = await fromPublicCache(
    c,
    'video-gallery',
    `${new URL(c.req.url).origin}/vd/${slug}/gallery/${embedId}`,
  );
  if (!answer.ok) return errorJson(503, 'unavailable', 'video service unavailable');
  const gallery = (await answer.json()) as unknown;
  return gallery === null ? notFound() : okJson(gallery, 'public, max-age=30');
});

// -------------------------------------------------------------------- config

videoEdgeRoutes.get('/vd/:slug/:embedId/config', async (c) => {
  const found = await videoOf(c);
  if ('response' in found) return found.response;
  const { slug, video } = found;
  if (!(await websiteAllowed(c, slug, video))) return refusedWebsite();
  const { embedId, expiry, source } = video;
  const answer = (config: VideoPublicConfig) => okJson(config);
  if (expired(video)) {
    return answer({
      state: 'expired',
      embed_id: embedId,
      mode: expiry.mode,
      text: expiry.text,
      url: expiry.url,
    });
  }
  if (source === null) return answer({ state: 'processing', embed_id: embedId });
  const now = Date.now();
  const base = `/vd/${slug}/${embedId}`;
  const signed =
    video.allowedDomains.length === 0
      ? null
      : await signedQuery(
          gatewaySecret(c.env),
          { tenantId: video.tenantId, embedId, scope: source.jobId },
          now,
        );
  return answer({
    state: 'ready',
    embed_id: embedId,
    tenant: slug,
    version: video.version,
    source_id: source.id,
    duration_s: source.durationS,
    width: source.width,
    height: source.height,
    playlist: `${base}/hls/${source.jobId}/master.m3u8${signed === null ? '' : `?${signed.query}`}`,
    poster:
      video.definition.poster_url !== ''
        ? video.definition.poster_url
        : source.poster
          ? `${base}/poster.jpg?v=${source.id}`
          : null,
    captions: video.captions.map(({ locale, label }) => ({
      locale,
      label,
      src: `${base}/captions/${locale}.vtt?v=${String(video.version)}`,
    })),
    renew_at: signed === null ? null : signed.exp * 1000 - RENEW_BEFORE_MS,
    now,
    definition: video.definition,
  });
});

// --------------------------------------------------------------------- files

/** A file of a version: whole from the public cache, a `Range` from R2. */
async function hlsFile(
  c: Ctx,
  video: VideoDelivery,
  sourceId: string,
  jobId: string,
  file: string,
) {
  const range = c.req.header('range');
  const bucket = c.env.FILES;
  if (range !== undefined && !file.endsWith('.m3u8') && bucket !== undefined) {
    const key = `tenants/${video.tenantId}/videos/${sourceId}/hls/${jobId}/${file}`;
    const head = await bucket.head(key);
    if (head === null) return null;
    return rangedObject(bucket, key, head.size, range, { 'content-type': hlsContentType(file) });
  }
  const answer = await fromPublicCache(
    c,
    'video-file',
    `https://any.internal/${video.tenantId}/${sourceId}/${jobId}/${file}`,
  );
  return answer.ok ? answer : null;
}

function withHeaders(
  body: BodyInit | null,
  from: Response,
  headers: Record<string, string>,
): Response {
  const response = new Response(body, { status: from.status, headers: OPEN_CORS });
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag']) {
    const value = from.headers.get(name);
    if (value !== null) response.headers.set(name, value);
  }
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

videoEdgeRoutes.get('/vd/:slug/:embedId/hls/:jobId/:file', async (c) => {
  const jobId = c.req.param('jobId');
  const file = c.req.param('file');
  if (!JOB_RE.test(jobId) || !COURSE_HLS_FILE_RE.test(file)) return notFound();
  const found = await videoOf(c);
  if ('response' in found) return found.response;
  const { video } = found;
  if (expired(video)) return errorJson(410, 'expired', 'this video is no longer available');
  const now = Date.now();
  const source = [video.source, ...video.previous.filter((old) => old.until > now)].find(
    (version) => version?.jobId === jobId,
  );
  if (source === null || source === undefined) return notFound();
  const limited = video.allowedDomains.length > 0;
  const query = new URL(c.req.url).searchParams;
  if (
    limited &&
    !(await validQuery(
      gatewaySecret(c.env),
      { tenantId: video.tenantId, embedId: video.embedId, scope: jobId },
      query,
      now,
    ))
  ) {
    return refusedWebsite();
  }
  const answer = await hlsFile(c, video, source.id, jobId, file);
  if (answer === null) return notFound();
  // Names never change content (one folder per processing job).
  const headers = {
    'cache-control': `${limited ? 'private' : 'public'}, max-age=86400, immutable`,
  };
  if (!file.endsWith('.m3u8') || !limited) return withHeaders(answer.body, answer, headers);
  const signed = `e=${query.get('e') ?? ''}&s=${query.get('s') ?? ''}`;
  const playlist = rewritePlaylist(await answer.text(), (name) => `${name}?${signed}`);
  if (playlist === null) {
    await reportEdgeError(c.env, new Error(`invalid URI in the playlist ${file} of ${source.id}`), {
      source: 'edge',
      module: 'video',
      route: '/vd/:slug/:embedId/hls/:jobId/:file',
    });
    return errorJson(502, 'bad_gateway', 'invalid playlist');
  }
  return new Response(playlist, {
    headers: { ...OPEN_CORS, 'content-type': hlsContentType(file), 'cache-control': 'no-store' },
  });
});

/** Always the image of the version online, at an address that never changes: emails, previews, galleries. */
videoEdgeRoutes.get('/vd/:slug/:embedId/poster.jpg', async (c) => {
  const found = await videoOf(c);
  if ('response' in found) return found.response;
  const { source, definition } = found.video;
  if (definition.poster_url !== '') return c.redirect(definition.poster_url, 302);
  if (source === null || !source.poster) return notFound();
  const answer = await hlsFile(c, found.video, source.id, source.jobId, 'poster.jpg');
  if (answer === null) return notFound();
  return withHeaders(answer.body, answer, {
    'cache-control':
      c.req.query('v') === source.id
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300',
    'cross-origin-resource-policy': 'cross-origin',
  });
});

videoEdgeRoutes.get('/vd/:slug/:embedId/captions/:file', async (c) => {
  const locale = CAPTION_RE.exec(c.req.param('file'))?.[1];
  if (locale === undefined) return notFound();
  const found = await videoOf(c);
  if ('response' in found) return found.response;
  const { slug, video } = found;
  if (!video.captions.some((caption) => caption.locale === locale)) return notFound();
  if (expired(video)) return errorJson(410, 'expired', 'this video is no longer available');
  if (!(await websiteAllowed(c, slug, video))) return refusedWebsite();
  const answer = await fromPublicCache(
    c,
    'video-caption',
    `${new URL(c.req.url).origin}/vd/${slug}/${video.embedId}/captions/${locale}`,
  );
  if (!answer.ok) return notFound();
  return withHeaders(answer.body, answer, { 'cache-control': 'private, max-age=3600' });
});

// -------------------------------------------------------------------- events

videoEdgeRoutes.post('/vd/:slug/:embedId/events', async (c) => {
  const raw = await readBoundedText(c, VIDEO_EVENTS_MAX_BYTES);
  if (raw === null) return errorJson(413, 'payload_too_large', 'request too large');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return errorJson(400, 'bad_request', 'invalid JSON');
  }
  const body = videoEventsBodySchema.safeParse(json);
  if (!body.success) return errorJson(400, 'bad_request', 'invalid events');
  const found = await videoOf(c);
  if ('response' in found) return found.response;
  const { slug, video } = found;
  if (!(await websiteAllowed(c, slug, video))) return refusedWebsite();
  try {
    await callCore<VideosGatewayOps, 'videos.track'>(
      c.env,
      'videos.track',
      { slug },
      clientInfo(c),
      { embedId: video.embedId, host: eventHost(c), body: body.data },
    );
  } catch (error) {
    return fromGatewayError(error);
  }
  return new Response(null, { status: 204, headers: OPEN_CORS });
});

/** Website of the page; for our hosted page in a frame, the website around it (`?h=`). */
function eventHost(c: Ctx): string {
  const page = askingPage(c);
  if (page === null) return '';
  const around = c.req.query('h') ?? '';
  const host = ours(c, page) && /^[a-z0-9.-]{1,253}$/i.test(around) ? around : page.hostname;
  return host
    .toLowerCase()
    .replace(/^www\./, '')
    .slice(0, 253);
}

// --------------------------------------------------------------- hosted page

videoEdgeRoutes.get('/vd/:slug/:embedId', async (c) => {
  const found = await videoOf(c);
  if ('response' in found) return c.text('Not found', 404, { 'cache-control': 'no-store' });
  const { slug, video } = found;
  const around = askingPage(c);
  const limited = video.allowedDomains.length > 0;
  let query = '';
  if (limited) {
    // In a frame of an allowed website only; the browser also enforces `frame-ancestors`.
    const host = around?.hostname.toLowerCase() ?? '';
    if (!video.allowedDomains.some((domain) => hostMatches(domain, host))) {
      return c.text('This video cannot be shown here', 403, { 'cache-control': 'no-store' });
    }
    const { query: signed } = await signedQuery(
      gatewaySecret(c.env),
      { tenantId: video.tenantId, embedId: video.embedId, scope: 'page' },
      Date.now(),
    );
    query = signed;
  }
  const host = around === null || ours(c, around) ? '' : around.hostname;
  const ancestors = video.allowedDomains.flatMap((domain) =>
    ['https', 'http'].flatMap((scheme) => [`${scheme}://${domain}`, `${scheme}://*.${domain}`]),
  );
  const title = escapeHtml(video.name);
  const image = `${new URL(c.req.url).origin}/vd/${slug}/${video.embedId}/poster.jpg`;
  return c.html(
    `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<meta property="og:title" content="${title}">
<meta property="og:image" content="${image}">
<style>html,body{margin:0;min-height:100%;background:#0c0d12}body{display:grid;place-items:center;min-height:100vh}body>div{width:100%;max-width:calc(100vh * ${String(video.source?.width ?? 16)} / ${String(video.source?.height ?? 9)})}</style>
</head>
<body>
<div data-amable-video="${video.embedId}" data-amable-tenant="${slug}" data-amable-hosted="${escapeHtml(query)}" data-amable-host="${escapeHtml(host)}"></div>
<script async src="/video.js?v=${VIDEO_BUNDLE_HASH}"></script>
</body>
</html>`,
    200,
    {
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': [
        "object-src 'none'",
        "base-uri 'none'",
        ...(limited ? [`frame-ancestors ${ancestors.join(' ')}`] : []),
      ].join('; '),
    },
  );
});
