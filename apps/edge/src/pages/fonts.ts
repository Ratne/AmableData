import {
  FONT_FILE_RE,
  FONTS_PATH,
  googleFamilies,
  googleFontUrl,
  ownFontCss,
  type PageDocument,
  type PageFonts,
} from '@amable/builder';

/** A page is made behind the scenes, but the first one of all has a visitor waiting. */
const WAIT_MS = 2_000;
/** Beyond these the page would get heavier or slower than with Google's links, which stay. */
const MAX_FAMILIES = 8;
const MAX_CSS = 64 * 1024;
/** Google picks the file format from the browser: this one gets WOFF2, split by alphabet. */
const BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** Stylesheets of the Google fonts of a page. One that does not arrive keeps its link. */
export async function pageFonts(doc: PageDocument): Promise<PageFonts> {
  const found = await Promise.all(
    googleFamilies(doc)
      .slice(0, MAX_FAMILIES)
      .map(async (family): Promise<[string, string][]> => {
        try {
          const res = await fetch(googleFontUrl(family), {
            headers: { 'user-agent': BROWSER },
            signal: AbortSignal.timeout(WAIT_MS),
            cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 86_400, '400': 3_600 } },
          });
          const text = await res.text();
          // How Google says that the family does not exist.
          if (res.status === 400) return [[family, '']];
          const css = res.ok && text.length <= MAX_CSS ? ownFontCss(text) : null;
          if (css !== null) return [[family, css]];
          console.warn(`[pages] font ${family}: unexpected answer (${String(res.status)})`);
        } catch (error) {
          console.warn(`[pages] font ${family} not loaded`, error);
        }
        return [];
      }),
  );
  return Object.fromEntries(found.flat());
}

const notFound = () =>
  new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

/** A font file; its name changes with its content. */
export async function fontFile(url: URL): Promise<Response> {
  const path = url.pathname.slice(FONTS_PATH.length);
  if (!FONT_FILE_RE.test(path)) return notFound();
  const address = `https://fonts.gstatic.com${path}`;
  try {
    // Only for the answer to begin: a slow file is not cut halfway.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 5_000);
    const res = await fetch(address, { signal: abort.signal }).finally(() => clearTimeout(timer));
    if (res.ok) {
      return new Response(res.body, {
        headers: {
          'content-type': 'font/woff2',
          'cache-control': 'public, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    if (res.status === 404) return notFound();
  } catch (error) {
    console.warn('[pages] font file not loaded', error);
  }
  // The browser may still reach it.
  return new Response(null, {
    status: 302,
    headers: { location: address, 'cache-control': 'no-store' },
  });
}
