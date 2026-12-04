import { esc } from './css';

/**
 * Lighter images of the live page. `/m/<workspace>/<file>?w=<width>` answers in
 * AVIF or WebP, or in the original format for the browsers that know neither
 * (the edge reads `Accept`). Without `?w=` the original file is served: emails,
 * social previews and downloads keep using that.
 */

/** The only widths that can be asked for; `full` keeps the size and changes the format. */
export const IMAGE_WIDTHS = [320, 640, 960, 1280, 1920] as const;
export type ImageWidth = (typeof IMAGE_WIDTHS)[number] | 'full';
const LARGEST = 1920;

/** Library images of a page by file name, with their size in pixels (null = not known). */
export type PageImages = Readonly<Record<string, readonly [width: number, height: number] | null>>;

/** Extensions with lighter versions (GIF may be animated, AVIF is already light). */
export const LIGHTER_IMAGE = 'png|jpe?g|webp';
const LIBRARY_URL = new RegExp(
  `^(?:https?://[^/?#"'<>\\s]+)?/m/[^/?#]+/([A-Za-z0-9]{10,40}\\.(?:${LIGHTER_IMAGE}))$`,
);

/** Library file of a URL, when it is one of the images of the page. */
function fileOf(url: string, images: PageImages): string | null {
  const file = LIBRARY_URL.exec(url)?.[1];
  return file !== undefined && Object.hasOwn(images, file) ? file : null;
}

/** Widths worth offering for an image, narrowest first. */
export function imageWidths(size: readonly [number, number] | null): ImageWidth[] {
  if (size === null) return ['full'];
  const [width] = size;
  return [...IMAGE_WIDTHS.filter((w) => w < width), ...(width <= LARGEST ? ['full' as const] : [])];
}

/** `sizes` of an image of this natural width; the tag tells the widget's own image from one in its text. */
export type ImageSizes = (naturalWidth: number, tag: string) => string;

/** A CSS background. `fitted` (cover, contain): its size on the page does not depend on the file. */
export function lighterBackground(url: string, images: PageImages, fitted: boolean): string {
  const file = fileOf(url, images);
  if (file === null) return url;
  return `${url}?w=${fitted && (images[file]?.[0] ?? 0) > LARGEST ? LARGEST : 'full'}`;
}

const ATTRIBUTE = /([^\s=<>"'/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/g;
/** A tag that never closes is matched as far as it goes, and left alone: no second look at the same text. */
const IMG = `<img\\b(?:[^>"']|"[^"]*"|'[^']*')*>?`;
// Comments and raw-text elements are matched first, to be left alone.
const IMAGES = new RegExp(
  `<!--[\\s\\S]*?(?:-->|$)|<(script|style|textarea|title|template)\\b[\\s\\S]*?(?:</\\1|$)|<picture\\b[\\s\\S]*?(?:</picture|$)|${IMG}`,
  'gi',
);
const IN_PICTURE = new RegExp(`${IMG}|${IMG.replace('img', 'source')}`, 'gi');

interface Attribute {
  readonly value: string;
  /** Position of the end of the value, inside its quotes. */
  readonly end: number;
}

function attributes(tag: string): Map<string, Attribute> {
  const found = new Map<string, Attribute>();
  const start = /^<[a-z]+/i.exec(tag)?.[0].length ?? 0;
  for (const match of tag.slice(start).matchAll(ATTRIBUTE)) {
    const name = match[1]!.toLowerCase();
    // Browsers keep the first of two attributes with the same name.
    if (found.has(name)) continue;
    const raw = match[2] ?? '';
    const quoted = /^["']/.test(raw);
    const value = (quoted ? raw.slice(1, -1) : raw).trimEnd();
    const end =
      start + match.index + match[0].length - raw.length + (quoted ? 1 : 0) + value.length;
    found.set(name, { value: value.trimStart(), end });
  }
  return found;
}

const append = (tag: string, { end }: Attribute, text: string): string =>
  tag.slice(0, end) + text + tag.slice(end);

/** Same image at the same size, in a lighter format: nothing on the page can move. */
function lighterFormat(tag: string, name: 'src' | 'srcset', images: PageImages): string {
  const attribute = attributes(tag).get(name);
  if (attribute === undefined || fileOf(attribute.value, images) === null) return tag;
  return append(tag, attribute, '?w=full');
}

/**
 * `<img>` tags of our own library in a piece of HTML.
 *
 * Without `sizes` only the format changes: in author HTML a list of widths would
 * change the natural size of the images the author left without one. With
 * `sizes` (widgets, whose CSS is ours) the tag also gets its dimensions, which
 * keep the place while it loads, and a list of widths to choose from.
 */
export function lighterImages(html: string, images: PageImages, sizes?: ImageSizes): string {
  return html.replace(IMAGES, (match) => {
    if (/^<picture/i.test(match)) {
      // Another file for tablet or phone: each one with its own proportions.
      return match.replace(IN_PICTURE, (tag) =>
        lighterFormat(tag, /^<img/i.test(tag) ? 'src' : 'srcset', images),
      );
    }
    if (!/^<img/i.test(match) || !match.endsWith('>')) return match;
    const tag = attributes(match);
    const src = tag.get('src');
    if (src === undefined || tag.has('srcset')) return match;
    const file = fileOf(src.value, images);
    if (file === null) return match;
    const size = images[file] ?? null;
    const sized =
      tag.has('width') || tag.has('height') || /height/i.test(tag.get('style')?.value ?? '');
    if (sizes === undefined || size === null || sized) {
      return lighterFormat(match, 'src', images);
    }
    const [width, height] = size;
    const widths = imageWidths(size);
    const url = (w: ImageWidth) => `${src.value}?w=${String(w)}`;
    const list =
      widths.length < 2
        ? ''
        : ` srcset="${widths.map((w) => `${url(w)} ${String(w === 'full' ? width : w)}w`).join(', ')}" sizes="${esc(sizes(width, match))}"`;
    const lighter = append(match, src, `?w=${String(widths.at(-1) ?? 'full')}`);
    return lighter.replace(
      /^<img/i,
      (open) => `${open} data-b-size width="${String(width)}" height="${String(height)}"${list}`,
    );
  });
}
