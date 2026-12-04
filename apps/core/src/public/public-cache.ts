import { tenantSitesStub } from '@amable/app-edge/analytics';
import type { PublicCacheChange } from '@amable/api-types';
import type { Context } from 'hono';
import type { CrmOpName, CrmOpOutput } from '../crm/ops';
import { edgeOrigin, type Env } from '../env';
import { getTenant, type AppEnv } from '../middleware';

/**
 * The edge keeps ready copies of pages, images and form configurations in front
 * of its code (apps/edge/src/public/cached.ts). This says which of them a write
 * makes old. A missed notice is not an error: copies refresh by themselves,
 * within a minute and one visit.
 */

interface Site {
  readonly tenantId: string;
  readonly slug: string;
  /** Public origin of the edge worker. */
  readonly edge: string;
}

/** `https://<host><path>` once a domain is connected, else the edge fallback `/p/<slug><path>`. */
export function pagePublicUrl(
  edge: string,
  slug: string,
  page: { readonly host: string | null; readonly path: string },
): string {
  if (page.host !== null) return `https://${page.host}${page.path}`;
  return `${edge}/p/${slug}${page.path === '/' ? '' : page.path}`;
}

const purge = (...tags: string[]): PublicCacheChange => ({ purge: tags, warm: [] });

/** Copies made old by a successful CRM operation; `null` for the operations visitors never see. */
function publicCacheChange(
  op: CrmOpName,
  input: unknown,
  value: unknown,
  { tenantId, slug, edge }: Site,
): PublicCacheChange | null {
  const { id } = input as { id: string };
  const pageTags = () => [`page:${id}`, `sitemap:${tenantId}`];
  switch (op) {
    case 'pages.publish': {
      // A stale draft is answered without publishing.
      if (!('page' in (value as object))) return null;
      const { page } = value as Extract<CrmOpOutput<'pages.publish'>, { page: unknown }>;
      return { purge: pageTags(), warm: [pagePublicUrl(edge, slug, page)] };
    }
    case 'pages.update': {
      // Title, SEO and settings go online with the next publish; the address at once.
      const { data } = input as { data: { path?: unknown; host?: unknown } };
      const page = value as CrmOpOutput<'pages.update'>;
      if (page.status !== 'published' || (data.path === undefined && data.host === undefined))
        return null;
      return { purge: pageTags(), warm: [pagePublicUrl(edge, slug, page)] };
    }
    case 'pages.unpublish':
    case 'pages.delete':
      return purge(...pageTags());
    case 'pages.folders.setCode':
    case 'pages.folders.update':
    case 'pages.folders.delete':
    case 'pages.folders.moveItems':
      return purge(`pages:${tenantId}`);
    case 'pages.deleteMedia':
      return purge(`media:${(value as CrmOpOutput<'pages.deleteMedia'>).file}`);
    case 'forms.update':
    case 'forms.delete':
    case 'forms.archive':
    case 'forms.restore':
      return purge(`form:${id}`);
    default:
      return null;
  }
}

/** Tells the edge in the background; never fails the write that caused it. */
export function notifyPublicCache(c: Context<AppEnv>, change: PublicCacheChange | null): void {
  const analytics: Env['ANALYTICS'] = c.env.ANALYTICS;
  if (change === null || analytics === undefined) return;
  const task = Promise.resolve()
    .then(() => tenantSitesStub(analytics, getTenant(c).tenant.id).refreshPublicCache(change))
    // The edge may still run a release without this method.
    .catch((error: unknown) => console.error('[public cache] edge not told', error));
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // No ExecutionContext (tests): the notice still goes out.
  }
}

/** Every CRM write of the panel, the API and the agents passes here (see `callCrm`). */
export function afterCrmOp(
  c: Context<AppEnv>,
  op: CrmOpName,
  input: unknown,
  value: unknown,
): void {
  if (!op.startsWith('pages.') && !op.startsWith('forms.')) return;
  const { tenant } = getTenant(c);
  const site = { tenantId: tenant.id, slug: tenant.slug, edge: edgeOrigin(c.env) };
  try {
    notifyPublicCache(c, publicCacheChange(op, input, value, site));
  } catch (error) {
    // The write is already committed.
    console.error('[public cache] notice failed', error);
  }
}
