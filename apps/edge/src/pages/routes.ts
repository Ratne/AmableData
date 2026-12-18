import { FONT_FILE_RE, FONTS_PATH, IMAGE_WIDTHS, LIGHTER_IMAGE } from '@amable/builder';
import { Hono, type Context, type Handler } from 'hono';
import type { Env } from '../env';
import { callCoreRaw, clientInfo } from '../gateway';
import { fromPublicCache } from '../public/cached';
import { MEDIA_BROWSER_CACHE } from '../public/origin';
import { notFoundPage, PAGE_MOVED, unavailable } from './render';

/**
 * Published landing pages on the edge:
 * - `GET /p/:slug`, `/p/:slug/*`: fallback URLs (before a domain is connected, and in dev);
 * - `GET /p/:slug/sitemap.xml`;
 * - `GET /m/_fonts/…`: files of the Google fonts of the pages (./fonts.ts);
 * - `GET /m/:slug/:file`: media files (R2, through the core raw op);
 * - `pagesCatchAll`: `<host>/<path>` on connected customer hostnames, plus
 *   `/sitemap.xml` and `/robots.txt`.
 * Pages, sitemaps and images come from the public cache (see ../public/cached.ts).
 */
export const pagesEdgeRoutes = new Hono<{ Bindings: Env }>();

type Ctx = Context<{ Bindings: Env }>;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/i;
const FILE_RE = /^[A-Za-z0-9]{10,40}\.[a-z0-9]{2,5}$/;
const LIGHTER_RE = new RegExp(`\\.(?:${LIGHTER_IMAGE})$`);
const WIDTHS: readonly string[] = [...IMAGE_WIDTHS.map(String), 'full'];
const IMAGE_RE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/;
const BROWSER_CACHE = 'public, max-age=60';

async function servePage(c: Ctx): Promise<Response> {
  const page = await fromPublicCache(c, 'page');
  const moved = page.headers.get(PAGE_MOVED)?.split(' ');
  if (moved !== undefined) {
    const target = new URL(moved[1]!);
    // Campaign parameters, a returning payment: the query is the visitor's, the copy does not have it.
    target.search = new URL(c.req.url).search;
    // `no-cache`: a page can go back where it was.
    return new Response(null, {
      status: Number(moved[0]),
      headers: { location: target.href, 'cache-control': 'no-cache' },
    });
  }
  // The longer life is for our cache only: we can empty that one, not the browser's.
  if (page.ok) page.headers.set('cache-control', BROWSER_CACHE);
  return page;
}

/**
 * `<width>.<format>` of `?w=`: the lightest format the browser says it can show.
 * Any other width is ignored, so that nobody can have versions made at will.
 */
function imageVariant(c: Ctx, file: string): string {
  const width = c.req.query('w') ?? '';
  if (!WIDTHS.includes(width) || !LIGHTER_RE.test(file)) return '';
  const accept = c.req.header('accept') ?? '';
  const format = ['avif', 'webp'].find((name) => accept.includes(`image/${name}`)) ?? 'original';
  return `${width}.${format}`;
}

pagesEdgeRoutes.get(`${FONTS_PATH}/s/:family/:version/:file`, async (c) => {
  const known = FONT_FILE_RE.test(new URL(c.req.url).pathname.slice(FONTS_PATH.length));
  return known ? await fromPublicCache(c, 'font') : c.text('Not found', 404);
});

pagesEdgeRoutes.get('/m/:slug/:file', async (c) => {
  const slug = c.req.param('slug');
  const file = c.req.param('file');
  if (!SLUG_RE.test(slug) || !FILE_RE.test(file)) return c.text('Not found', 404);
  const range = c.req.header('range');
  // Videos and documents are streamed from the core: the cache would answer a
  // Range request with the whole file, and Safari needs the 206.
  if (range === undefined && IMAGE_RE.test(file)) {
    const variant = imageVariant(c, file);
    const image = await fromPublicCache(c, 'media', c.req.url, variant);
    if (!image.ok) return c.text('Not found', image.status === 404 ? 404 : 502);
    image.headers.set('cache-control', image.headers.get(MEDIA_BROWSER_CACHE) ?? 'no-store');
    image.headers.delete(MEDIA_BROWSER_CACHE);
    if (variant !== '') image.headers.set('vary', 'accept');
    return image;
  }
  try {
    const res = await callCoreRaw(
      c.env,
      'pages.media',
      { slug },
      clientInfo(c),
      range ? { file, range } : { file },
    );
    if (res.status === 416)
      return new Response(null, { status: 416, headers: new Headers(res.headers) });
    if (!res.ok) return c.text('Not found', res.status === 404 ? 404 : 502);
    // 206 for a Range request (video seeking), 200 otherwise.
    return new Response(res.body, { status: res.status, headers: new Headers(res.headers) });
  } catch (error) {
    return unavailable(error);
  }
});

pagesEdgeRoutes.get('/p/:slug/sitemap.xml', (c) =>
  SLUG_RE.test(c.req.param('slug')) ? fromPublicCache(c, 'sitemap') : notFoundPage(),
);

const fallbackPage: Handler<{ Bindings: Env }> = (c) =>
  SLUG_RE.test(c.req.param('slug') ?? '') ? servePage(c) : notFoundPage();
pagesEdgeRoutes.get('/p/:slug', fallbackPage);
pagesEdgeRoutes.get('/p/:slug/*', fallbackPage);

/**
 * Published pages on connected customer hostnames (`GET <host>/<path>`), plus
 * their sitemap.xml / robots.txt. Mounted last: every other edge route wins.
 */
export const pagesCatchAll: Handler<{ Bindings: Env }> = (c) => {
  const url = new URL(c.req.url);
  if (url.pathname === '/robots.txt') {
    return c.text(`User-agent: *\nAllow: /\nSitemap: ${url.origin}/sitemap.xml\n`, 200, {
      'cache-control': 'public, max-age=3600',
    });
  }
  return url.pathname === '/sitemap.xml' ? fromPublicCache(c, 'sitemap') : servePage(c);
};
