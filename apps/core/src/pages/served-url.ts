import { edgeOrigin, type Env } from '../env';
import { pagePublicUrl } from '../public/public-cache';
import { servingHost, type ConnectedDomains, type PageAddress } from './addresses';

/** Domains of the workspace that can be given to landing pages, with the paths each is limited to. */
export async function connectedDomains(
  env: Env,
  tenantId: string,
  alsoTracking = false,
): Promise<ConnectedDomains> {
  const { results } = await env.DB.prepare(
    `SELECT hostname, paths FROM domains
     WHERE tenant_id = ? AND kind IN ('app', ?) AND status = 'verified' ORDER BY kind DESC`,
  )
    .bind(tenantId, alsoTracking ? 'tracking' : 'app')
    .all<{ hostname: string; paths: string }>();
  return Object.fromEntries(
    results.map(({ hostname, paths }) => [hostname, JSON.parse(paths) as string[]]),
  );
}

/**
 * The ones visitors can use: none in dev, where no domain points at the local edge.
 * Click tracking domains answer pages too, and some pages were given one by hand.
 */
export const servingDomains = async (env: Env, tenantId: string): Promise<ConnectedDomains> =>
  env.ENVIRONMENT === 'dev' ? {} : connectedDomains(env, tenantId, true);

/** Where visitors reach a page now: its domain only while it is connected, else the workspace address. */
export const servedUrl = (
  env: Env,
  slug: string,
  domains: ConnectedDomains,
  page: PageAddress,
): string =>
  pagePublicUrl(edgeOrigin(env), slug, { host: servingHost(domains, page), path: page.path });
