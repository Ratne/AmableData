import { bareHost, type GatewayClientInfo, type GatewayResponse, type GatewayTenantInfo } from '@amable/api-types';
import { IMAGE_WIDTHS, type PublishedPage } from '@amable/builder';
import { z } from 'zod';
import {
  createGatewayContext,
  GatewayError,
  type GatewayHandlers,
  type GatewayRawHandlers,
} from '../public/context';
import type { Env } from '../env';
import { servingHost } from './addresses';
import { fileCacheControl, fileHeaders } from './media';
import { servedUrl, servingDomains } from './served-url';
import { IMAGE_FORMATS, pageImages, storedVariant } from './variants';

/** Public ops reachable from the edge worker: published pages, sitemap, media files. */

const hostSchema = z.string().trim().toLowerCase().max(253).nullable();

const resolveInput = z.strictObject({ host: hostSchema, path: z.string().max(2000) });
const sitemapInput = z.strictObject({ host: hostSchema });
const mediaInput = z.strictObject({
  file: z.string().regex(/^[A-Za-z0-9]{10,40}\.[a-z0-9]{2,5}$/),
  /** Client `Range` header forwarded by the edge (video seeking; Safari/iOS need 206). */
  range: z.string().max(200).optional(),
  /** A lighter version of an image (see ./variants). */
  variant: z
    .strictObject({ width: z.union([z.literal(IMAGE_WIDTHS), z.literal('full')]), format: z.enum(IMAGE_FORMATS) })
    .optional(),
});

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new GatewayError(400, 'bad_request', 'invalid input');
  return result.data;
}

export const pagesGatewayHandlers: GatewayHandlers = {
  async 'pages.resolve'(ctx, input): Promise<PublishedPage> {
    const { host, path } = parse(resolveInput, input);
    const domains = () => servingDomains(ctx.env, ctx.tenant.id);
    const found = await ctx.crm('pages.resolve', {
      host,
      path: decodePath(path),
      ...(host === null ? { domains: await domains() } : {}),
    });
    if (found === null) throw new GatewayError(404, 'not_found', 'page not found');
    const media = await pageImages(ctx, found.document, found.settings.optimize_images);
    // Undefined from an object still on the release before: code updates reach objects minutes later.
    const from = found.moved_from ?? null;
    let to: string | null = null;
    if (from !== null) {
      const serving = await domains();
      // With its domain not connected a page is shown here: two workspace addresses never lead to each other.
      const onlyHere = host === null && found.page.host !== null && servingHost(serving, found.page) === null;
      // Same site, with or without `www.`: visitors stay on the host they came to, if it serves the page.
      const sameSite = host !== null && found.page.host !== null && bareHost(host) === bareHost(found.page.host);
      to = onlyHere ? null : servedUrl(ctx.env, ctx.tenant.slug, serving, sameSite ? { host, path: found.page.path } : found.page);
    }
    return {
      ...(media === undefined ? {} : { media }),
      page: { id: found.page.id, title: found.page.title, path: found.page.path, host: found.page.host },
      version: found.version,
      document: found.document,
      seo: found.seo,
      settings: found.settings,
      folder_code: found.folder_code,
      templates: found.templates,
      ...(from === null ? {} : { moved: { from, to } }),
    };
  },

  async 'pages.sitemap'(ctx, input) {
    const { host } = parse(sitemapInput, input);
    return ctx.crm('pages.sitemap', { host });
  },
};

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export const pagesGatewayRawHandlers: GatewayRawHandlers = {
  /**
   * Media file from R2 (file names are immutable ids, see `fileCacheControl`). Honours a
   * single `Range` (206), parsed here rather than delegated to R2 so the
   * headers always match the bytes; malformed or multi ranges get the whole file.
   */
  async 'pages.media'(ctx, input) {
    const { file, range, variant } = parse(mediaInput, input);
    const row = await ctx.crm('pages.mediaByFile', { file });
    if (row === null) return new Response('Not found', { status: 404 });
    const total = row.size;
    const headers: Record<string, string> = {
      ...fileHeaders(row.content_type, row.filename),
      'accept-ranges': 'bytes',
      'cache-control': fileCacheControl(row.content_type),
      etag: `"${row.sha256 ?? row.id}"`,
    };
    if (variant !== undefined) {
      const stored = await storedVariant(ctx, row, variant);
      if (typeof stored === 'object') {
        return new Response(stored.body, {
          headers: {
            ...fileHeaders(stored.type, row.filename),
            'cache-control': fileCacheControl(stored.type),
            'content-length': String(stored.size),
            etag: `"${row.sha256 ?? row.id}-${String(variant.width)}-${variant.format}"`,
          },
        });
      }
      // Being made: the next request may find it.
      if (stored === 'later') headers['cache-control'] = 'public, max-age=30';
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? '');
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start >= total || start > end) {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${String(total)}` } });
      }
      const length = end - start + 1;
      const object = await ctx.env.FILES.get(row.r2_key, { range: { offset: start, length } });
      if (object === null) return new Response('Not found', { status: 404 });
      return new Response(object.body, {
        status: 206,
        headers: { ...headers, 'content-length': String(length), 'content-range': `bytes ${String(start)}-${String(end)}/${String(total)}` },
      });
    }
    const object = await ctx.env.FILES.get(row.r2_key);
    if (object === null) return new Response('Not found', { status: 404 });
    return new Response(object.body, { headers: { ...headers, 'content-length': String(total) } });
  },
};

/** Installation op of the edge funnel routes (see `apps/edge/src/analytics/links/hosted-pages.ts`). */
export const PAGE_PUBLIC_URL_GATEWAY_OP = 'pages.publicUrl';

const publicUrlInput = z.strictObject({
  tenant_id: z.string().min(1).max(64),
  page_id: z.string().min(1).max(64),
});

/**
 * Public URL of a published page, used as a funnel destination (see `servedUrl`). The tenant travels in the
 * input (the edge only knows the tenant id of the analytics site).
 */
export async function handlePagePublicUrlOp(
  env: Env,
  executionCtx: ExecutionContext,
  client: GatewayClientInfo,
  input: unknown,
): Promise<{ status: number; body: GatewayResponse<{ url: string }> }> {
  const fail = (error: GatewayError) => ({ status: error.status, body: { ok: false as const, error: error.toBody() } });
  const parsed = publicUrlInput.safeParse(input);
  if (!parsed.success) return fail(new GatewayError(400, 'bad_request', 'invalid input'));
  const tenant = await env.DB.prepare(`SELECT id, slug, name FROM tenants WHERE id = ?`)
    .bind(parsed.data.tenant_id)
    .first<GatewayTenantInfo>();
  if (tenant === null) return fail(new GatewayError(404, 'not_found', 'tenant not found'));
  const ctx = createGatewayContext({ env, executionCtx, tenant, client });
  try {
    const page = await ctx.crm('pages.get', { id: parsed.data.page_id });
    if (page.status !== 'published') return fail(new GatewayError(404, 'not_found', 'page not published'));
    return { status: 200, body: { ok: true, tenant, value: { url: servedUrl(env, tenant.slug, await servingDomains(env, tenant.id), page) } } };
  } catch (error) {
    if (error instanceof GatewayError) return fail(error.status === 404 ? error : new GatewayError(404, 'not_found', 'page not found'));
    throw error;
  }
}
