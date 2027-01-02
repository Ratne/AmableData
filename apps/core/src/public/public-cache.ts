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
  // `addr:`: what other pages left at the address this one goes live at.
  const pageTags = (path?: string) => [
    `page:${id}`,
    `sitemap:${tenantId}`,
    ...(path === undefined ? [] : [`addr:${tenantId}:${path}`]),
  ];
  switch (op) {
    case 'pages.publish': {
      // A stale draft is answered without publishing.
      if (!('page' in (value as object))) return null;
      const { page } = value as Extract<CrmOpOutput<'pages.publish'>, { page: unknown }>;
      // A template is never served: its pages are renewed by `refreshTemplatePages`.
      if (page.kind === 'template') return null;
      return { purge: pageTags(page.path), warm: [pagePublicUrl(edge, slug, page)] };
    }
    case 'pages.update': {
      // Title, SEO and settings go online with the next publish; the address at once.
      const { data } = input as { data: { path?: unknown; host?: unknown } };
      const page = value as CrmOpOutput<'pages.update'>;
      if (page.status !== 'published' || (data.path === undefined && data.host === undefined))
        return null;
      return { purge: pageTags(page.path), warm: [pagePublicUrl(edge, slug, page)] };
    }
    case 'pages.unpublish':
    case 'pages.delete':
      return purge(...pageTags());
    case 'pages.folders.setAddress':
      return (value as CrmOpOutput<'pages.folders.setAddress'>).applied ? purge(`pages:${tenantId}`) : null;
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
    case 'videos.update':
    case 'videos.applyTemplate':
    case 'videos.delete':
    case 'videos.restore':
    case 'videos.captions.put':
    case 'videos.captions.delete':
    case 'videos.galleries.update':
    case 'videos.galleries.delete':
      return purge(`video:${(value as { embed_id: string }).embed_id}`);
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

/** Tries of "Update pages"; past them the copies still renew themselves at the next visits, within minutes. */
const TEMPLATE_RETRY_MS = [0, 5_000, 20_000];

/**
 * After a template is published: renews, in the background, the copies of the
 * pages that show it (tagged `tpl:<id>`), then records the outcome on the
 * template (`template_sync`, shown in its editor) and in the audit log.
 */
export function refreshTemplatePages(
  c: Context<AppEnv>,
  template: { id: string; pages: number },
  done: (outcome: { ok: true } | { ok: false; error: string }) => Promise<void>,
): void {
  const analytics: Env['ANALYTICS'] = c.env.ANALYTICS;
  const tenantId = getTenant(c).tenant.id;
  const change: PublicCacheChange = { purge: [`tpl:${template.id}`], warm: [] };
  const task = (async () => {
    let error = 'the public cache could not be renewed';
    for (const wait of TEMPLATE_RETRY_MS) {
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        // No edge binding (local tests): nothing holds a copy.
        if (analytics === undefined || (await tenantSitesStub(analytics, tenantId).refreshPublicCache(change)) !== false) {
          return done({ ok: true });
        }
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
        console.error('[public cache] template pages not renewed', cause);
      }
    }
    return done({ ok: false, error: error.slice(0, 300) });
  })().catch((cause: unknown) => console.error('[public cache] template outcome not recorded', cause));
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // No ExecutionContext (tests): the task still runs.
  }
}

/** Every CRM write of the panel, the API and the agents passes here (see `callCrm`). */
export function afterCrmOp(
  c: Context<AppEnv>,
  op: CrmOpName,
  input: unknown,
  value: unknown,
): void {
  if (!/^(?:pages|forms|videos)\./.test(op)) return;
  const { tenant } = getTenant(c);
  const site = { tenantId: tenant.id, slug: tenant.slug, edge: edgeOrigin(c.env) };
  try {
    notifyPublicCache(c, publicCacheChange(op, input, value, site));
  } catch (error) {
    // The write is already committed.
    console.error('[public cache] notice failed', error);
  }
}
