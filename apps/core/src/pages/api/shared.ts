import { z } from '@hono/zod-openapi';
import { SITE_ID_RE, tenantSitesStub } from '@amable/app-edge/analytics';
import { namespace } from '../../analytics/service';
import { domainService } from '../../domains/runtime';
import { errorResponseSchema, idSchema, type MediaFile } from '@amable/api-types';
import {
  expandTemplates,
  isHtmlDocument,
  renderBuilderDocumentHtml,
  templateRefIds,
  type BuilderWarning,
  type FolderCode,
  type PageDocument,
} from '@amable/builder';
import { DEFAULT_ALLOWED_TAGS, sanitizeHtml } from '@amable/auth/security';
import '@amable/builder/phosphor-all';
import type { Context } from 'hono';
import { callCrm, json } from '../../crm/api/core';
import { getAuth, getTenant, type AppEnv } from '../../middleware';
import { agentPolicy } from '../../mcp/risk';
import type { MediaRow } from '../library';
import type { PageDetailRecord, PageRecord } from '../pages';
import { edgeOrigin } from '../../env';
import { pagePublicUrl } from '../../public/public-cache';
import { connectedDomains, servedUrl, servingDomains } from '../served-url';

export type Ctx = Context<AppEnv>;

export const pagesTag = ['Landing pages'];

export const sectionsTag = ['Saved sections'];

export const clipboardTag = ['Builder clipboard'];

export const mediaTag = ['Media'];

export const pageIdParam = z.object({ id: idSchema });

export const versionParam = z.object({ id: idSchema, versionId: idSchema });

export async function withUrls<T extends PageRecord>(
  c: Ctx,
  pages: readonly T[],
): Promise<(T & { public_url: string })[]> {
  const { id, slug } = getTenant(c).tenant;
  const domains = pages.some(({ host }) => host !== null) ? await servingDomains(c.env, id) : {};
  return pages.map((page) => ({
    ...page,
    public_url: servedUrl(c.env, slug, domains, page),
    ...('restrict_preview_assets' in page && page.restrict_preview_assets === true
      ? { preview_media_base: workspaceMediaBase(c) }
      : {}),
  }));
}

/** Whether the caller may change what visitors see. An agent key also needs the class in its policy. */
export function mayPublish(c: Ctx): boolean {
  const policy = agentPolicy(getAuth(c));
  return getTenant(c).can('pages:publish') && (policy === null || policy.publish === 'allow');
}

export const withUrl = async <T extends PageRecord>(c: Ctx, page: T) => (await withUrls(c, [page]))[0]!;

/** See `ConnectedDomains`. */
export const pageDomains = (c: Ctx) => connectedDomains(c.env, getTenant(c).tenant.id);

export function restrictPreviewAssets(c: Ctx): boolean {
  const policy = agentPolicy(getAuth(c));
  return policy !== null && policy.outbound !== 'allow';
}

export function workspaceMediaBase(c: Ctx) {
  return `${edgeOrigin(c.env)}/m/${getTenant(c).tenant.slug}/`;
}

export async function listPageHosts(c: Ctx) {
  const { tenant } = getTenant(c);
  const domains = await domainService(c.env).list(tenant.id);
  return {
    default_base_url: pagePublicUrl(edgeOrigin(c.env), tenant.slug, { host: null, path: '/' }),
    data: domains
      .filter(({ kind }) => kind === 'app')
      .map(({ hostname, status, paths }) => ({ hostname, status, paths })),
  };
}

async function isAnalyticsSiteAvailable(c: Ctx, siteId: string): Promise<boolean> {
  if (!SITE_ID_RE.test(siteId)) return false;
  const siteIds = await tenantSitesStub(namespace(c), getTenant(c).tenant.id).indexList();
  // Advisory only: an interrupted delete can temporarily leave a stale index entry.
  // Never open the site DO during page validation or publication diagnostics.
  return siteIds.includes(siteId);
}

export async function pageMetadataWarnings(c: Ctx, page: PageRecord): Promise<BuilderWarning[]> {
  const warnings: BuilderWarning[] = [];
  if (page.host !== null) {
    const hosts = await listPageHosts(c).catch(() => null);
    if (
      !hosts ||
      !hosts.data.some(({ hostname, status }) => hostname === page.host && status === 'verified')
    ) {
      warnings.push({
        path: 'host',
        message: 'The page host could not be verified.',
        hint: 'Use a verified app domain from GET /pageHosts.',
      });
    }
  }
  const siteId = page.settings.analytics_site_id;
  if (siteId !== null && !(await isAnalyticsSiteAvailable(c, siteId).catch(() => false))) {
    warnings.push({
      path: 'settings.analytics_site_id',
      message: 'The analytics site is missing or unavailable.',
      hint: 'Use a site from this workspace or set analytics_site_id to null.',
    });
  }
  if (page.editor_kind === 'canvas') {
    for (const field of ['title', 'description'] as const) {
      if (page.seo[field] === null)
        warnings.push({
          path: 'seo.' + field,
          message: 'The SEO ' + field + ' is missing.',
          hint: 'Set it in the page SEO settings.',
        });
    }
  }
  return warnings;
}

export function serializeMedia(c: Ctx, row: MediaRow): MediaFile {
  const slug = getTenant(c).tenant.slug;
  return {
    id: row.id,
    filename: row.filename,
    content_type: row.content_type,
    size: row.size,
    url: `${edgeOrigin(c.env)}/m/${slug}/${row.file}`,
    preview_url: `/api/v2/t/${slug}/media/${row.id}/content`,
    created_at: new Date(row.created_at).toISOString(),
    deleted_at: row.deleted_at === null ? null : new Date(row.deleted_at).toISOString(),
    folder_id: row.folder_id,
  };
}

export const errorJson = (description: string) => json(errorResponseSchema, description);

/** `<path segments or "home">.page.zip`, ASCII only (it goes into a quoted header). */
export function exportFileName(page: Pick<PageRecord, 'path'>): string {
  const stem = page.path
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${stem === '' ? 'home' : stem.slice(0, 80)}.page.zip`;
}

/** A document with the published content of its synced templates inside the references. */
export async function withTemplates(c: Ctx, document: PageDocument): Promise<PageDocument> {
  if (isHtmlDocument(document)) return document;
  const ids = templateRefIds(document.body);
  if (ids.length === 0) return document;
  return expandTemplates(document, await callCrm(c, 'pages.templateContents', { ids }));
}

/** Draft rendered exactly like the public page, without the tracker. */
const previewTags = { ...DEFAULT_ALLOWED_TAGS, a: [] };

export function renderDraft(
  page: PageDetailRecord,
  slug: string,
  edge: string,
  folderCode: readonly FolderCode[],
  restrict = false,
): string {
  const url = pagePublicUrl(edge, slug, page);
  const mediaBaseUrl = `${edge}/m/${slug}/`;
  return renderBuilderDocumentHtml(page.draft, {
    mode: 'public',
    preview: true,
    folderCode,
    tenantSlug: slug,
    pageId: page.id,
    mediaBaseUrl,
    ...(restrict || page.restrict_preview_assets
      ? {
          restrictedPreview: {
            mediaBaseUrl,
            sanitizeMarkup: (html) => sanitizeHtml(html, { allowedTags: previewTags, allowStyles: true }),
          },
        }
      : {}),
    scriptOrigin: edge,
    meta: {
      title: page.seo.title ?? page.title,
      ...(page.seo.description === null ? {} : { description: page.seo.description }),
      canonical: page.seo.canonical ?? url,
      ...(page.seo.og_image === null ? {} : { ogImage: page.seo.og_image }),
      noindex: true,
      ...(page.settings.favicon === null ? {} : { favicon: page.settings.favicon }),
      lang: page.settings.lang ?? 'en',
    },
  });
}
