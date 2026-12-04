import {
  IMAGE_WIDTHS,
  imageWidths,
  isHtmlDocument,
  type ImageWidth,
  type PageDocument,
  type PageImages,
} from '@amable/builder';
import type { GatewayContext } from '../public/context';
import type { MediaRow } from './library';

/**
 * Lighter versions of the library images (Cloudflare Images): each one is made
 * once and kept in R2 next to the original. Nobody waits for one to be made:
 * until it is ready, and whenever it cannot be made, the original is served.
 */

export const IMAGE_FORMATS = ['avif', 'webp', 'original'] as const;
export interface ImageVariant {
  readonly width: ImageWidth;
  readonly format: (typeof IMAGE_FORMATS)[number];
}

/** Not GIF, which may be animated, nor AVIF: already light, and Images reads it on Enterprise plans only. */
const TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
type SourceType = (typeof TYPES)[number];
const MAX_BYTES = 20 * 1024 * 1024;
/** Explicit on purpose: without it WebP from a PNG is almost lossless, many times heavier. */
const QUALITY = { avif: 70, webp: 80, original: 80 } as const;
/** Monthly free transformations used up (Images error): no more attempts for a while. */
const QUOTA_USED_UP = 9422;
const QUOTA_PAUSE_MS = 60 * 60_000;
/** After an error Images gives no reliable way to tell a bad file from a bad moment. */
const RETRY_AFTER_MS = 24 * 60 * 60_000;
const MEASURE_WAIT_MS = 3_000;
/** Within the time a Worker may go on after its answer. */
const PREPARE_BUDGET_MS = 20_000;

/** Images and R2 calls at the same time for one page. */
const CONCURRENCY = 3;

let pausedUntil = 0;
const inProgress = new Set<string>();

/** Test hook. */
export function resetVariantState(): void {
  pausedUntil = 0;
  inProgress.clear();
}

const convertible = (row: MediaRow): boolean =>
  (TYPES as readonly string[]).includes(row.content_type) && row.size <= MAX_BYTES;

const variantKey = (originalKey: string, { width, format }: ImageVariant): string =>
  `${originalKey.replace('/media/', '/media-variants/')}/${String(width)}.${format}`;

/** Every R2 object that can exist next to an original (deleted with it). */
export const variantKeys = (originalKey: string): string[] =>
  [...IMAGE_WIDTHS, 'full' as const].flatMap((width) =>
    IMAGE_FORMATS.map((format) => variantKey(originalKey, { width, format })),
  );

/** Runs `task` on each item, a few at a time, until `deadline`. */
async function eachOf<T>(
  items: readonly T[],
  deadline: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const worker = async (): Promise<void> => {
    for (
      let next = queue.shift();
      next !== undefined && Date.now() < deadline;
      next = queue.shift()
    ) {
      await task(next).catch((error: unknown) => console.error('[pages] lighter images', error));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

/** Animated WebP or PNG: another format would keep the first frame only. */
async function animated(ctx: GatewayContext, row: MediaRow): Promise<boolean> {
  const mark = { 'image/webp': 'ANIM', 'image/png': 'acTL' }[row.content_type];
  if (mark === undefined) return false;
  const start = await ctx.env.FILES.get(row.r2_key, { range: { offset: 0, length: 32 * 1024 } });
  return (
    start !== null && new TextDecoder('latin1').decode(await start.arrayBuffer()).includes(mark)
  );
}

async function make(ctx: GatewayContext, row: MediaRow, variant: ImageVariant): Promise<void> {
  const images = ctx.env.IMAGES;
  const key = variantKey(row.r2_key, variant);
  if (images === undefined || Date.now() < pausedUntil || inProgress.has(key)) return;
  inProgress.add(key);
  /** Marks that the original is the best version there is, for good or until another attempt. */
  const keepOriginal = (retryAt = '') =>
    ctx.env.FILES.put(key, '', { customMetadata: { original: retryAt || 'always' } });
  try {
    if (await animated(ctx, row)) {
      await keepOriginal();
      return;
    }
    const object = await ctx.env.FILES.get(row.r2_key);
    if (object === null) return;
    const source = images.input(object.body);
    const sized =
      variant.width === 'full'
        ? source
        : source.transform({ width: variant.width, fit: 'scale-down' });
    const output = await sized.output({
      format:
        variant.format === 'original'
          ? (row.content_type as SourceType)
          : `image/${variant.format}`,
      quality: QUALITY[variant.format],
    });
    const response = output.response();
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength >= row.size) await keepOriginal();
    // The type is the one of the answer: a large AVIF comes back as WebP.
    else
      await ctx.env.FILES.put(key, bytes, {
        httpMetadata: { contentType: response.headers.get('content-type') ?? output.contentType() },
      });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    console.error(`[pages] lighter image of ${row.file} failed (${String(code)})`, error);
    if (code === QUOTA_USED_UP) pausedUntil = Date.now() + QUOTA_PAUSE_MS;
    else await keepOriginal(String(Date.now() + RETRY_AFTER_MS));
  } finally {
    inProgress.delete(key);
  }
}

/** The stored version; `original` = serve the original for good, `later` = only for now. */
export async function storedVariant(
  ctx: GatewayContext,
  row: MediaRow,
  variant: ImageVariant,
): Promise<{ body: ReadableStream; size: number; type: string } | 'original' | 'later'> {
  if (!convertible(row) || (variant.width === 'full' && variant.format === 'original'))
    return 'original';
  const stored = await ctx.env.FILES.get(variantKey(row.r2_key, variant));
  if (stored === null) {
    ctx.executionCtx.waitUntil(make(ctx, row, variant));
    return 'later';
  }
  const original = stored.customMetadata?.['original'];
  if (original === 'always') return 'original';
  if (original !== undefined) {
    if (Date.now() > Number(original)) ctx.executionCtx.waitUntil(make(ctx, row, variant));
    return 'later';
  }
  return {
    body: stored.body,
    size: stored.size,
    type: stored.httpMetadata?.contentType ?? row.content_type,
  };
}

const FILE_RE = /\/m\/[^/"'\\\s]+\/([A-Za-z0-9]{10,40}\.(?:png|jpe?g|webp))/g;

/**
 * Library images of a page with their size. New ones are measured here, as the
 * page is almost always asked for behind the scenes, and their versions are
 * prepared before a visitor needs them. `htmlToo` is the switch of the page for
 * author HTML; the images of the widgets are ours to write.
 */
export async function pageImages(
  ctx: GatewayContext,
  document: PageDocument,
  htmlToo: boolean,
): Promise<PageImages | undefined> {
  const images = ctx.env.IMAGES;
  const html = isHtmlDocument(document);
  if (images === undefined || (html && !htmlToo)) return undefined;
  const files = [...new Set([...JSON.stringify(document).matchAll(FILE_RE)].map((m) => m[1]!))];
  if (files.length === 0) return {};
  const rows = (await ctx.crm('pages.mediaByFiles', { files })).filter(convertible);

  const measure = async (row: MediaRow): Promise<void> => {
    const object = await ctx.env.FILES.get(row.r2_key);
    if (object === null) return;
    const size = await images.info(object.body);
    if (!('width' in size)) return;
    row.width = size.width;
    row.height = size.height;
    await ctx.crm('pages.setMediaSize', { id: row.id, width: row.width, height: row.height });
  };
  const unknown = rows.filter((row) => row.width === null);
  if (unknown.length > 0) {
    const measured = eachOf(unknown, Date.now() + PREPARE_BUDGET_MS, measure);
    ctx.executionCtx.waitUntil(measured);
    await Promise.race([measured, new Promise((resolve) => setTimeout(resolve, MEASURE_WAIT_MS))]);
  }
  ctx.executionCtx.waitUntil(prepare(ctx, rows, html));
  return Object.fromEntries(rows.map((row) => [row.file, sizeOf(row)]));
}

const sizeOf = (row: MediaRow): [number, number] | null =>
  row.width !== null && row.height !== null ? [row.width, row.height] : null;

/** Makes the versions a page will ask for and that are not in R2 yet, most useful first. */
async function prepare(
  ctx: GatewayContext,
  rows: readonly MediaRow[],
  formatOnly: boolean,
): Promise<void> {
  const deadline = Date.now() + PREPARE_BUDGET_MS;
  const stored = new Set<string>();
  await eachOf(rows, deadline, async (row) => {
    const folder = variantKey(row.r2_key, { width: 'full', format: 'avif' }).replace(/[^/]+$/, '');
    const { objects } = await ctx.env.FILES.list({ prefix: folder });
    for (const { key } of objects) stored.add(key);
  });
  const wanted = (['avif', 'webp'] as const).flatMap((format) =>
    rows.flatMap((row) =>
      // `full`: what the images without a list of widths ask for.
      [...new Set([...(formatOnly ? [] : imageWidths(sizeOf(row))), 'full' as const])].map(
        (width) => ({ row, width, format }),
      ),
    ),
  );
  const missing = wanted.filter((item) => !stored.has(variantKey(item.row.r2_key, item)));
  await eachOf(missing, deadline, (item) => make(ctx, item.row, item));
}
