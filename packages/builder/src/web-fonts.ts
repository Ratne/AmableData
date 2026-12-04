/**
 * Google fonts served from the site itself: the edge puts Google's stylesheet in
 * the page and answers for the files, so the first screen waits for no other
 * host and the visitor's address does not reach Google.
 */

/** CSS of each family, files included; '' = Google has no such font. Families not listed keep Google's link. */
export type PageFonts = Readonly<Record<string, string>>;

/** Where the edge serves the files: under `/m/`, always routed to it (`_` is never in a workspace slug). */
export const FONTS_PATH = '/m/_fonts';
/** Path of a font file, the same on fonts.gstatic.com. */
export const FONT_FILE_RE = /^\/s\/[a-z0-9]+\/v\d+\/[A-Za-z0-9_-]+\.woff2$/;

export const googleFontUrl = (family: string): string =>
  `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@400;500;600;700&display=swap`;

/** Google's stylesheet with the files on our address; null = not the stylesheet we know. */
export function ownFontCss(css: string): string | null {
  let known = !/[<\\]|@import/.test(css);
  const own = css
    .replace(/\/\*[^*]*\*\//g, '')
    .replace(/url\(([^)]*)\)/g, (_, url: string) => {
      const path = url.replace(/^https:\/\/fonts\.gstatic\.com(?=\/)/, '');
      if (path === url || !FONT_FILE_RE.test(path)) known = false;
      return `url(${FONTS_PATH}${path})`;
    })
    .replace(/\s+/g, ' ')
    .trim();
  return known && own.startsWith('@font-face') ? own : null;
}
