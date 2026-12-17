import type { GatewayTenantRef } from '@amable/api-types';
import type { Context } from 'hono';
import type { Env } from '../env';
import { normalizeHost, type EdgeHost } from '../public/hosts';

/**
 * Tenant of a portal call: the portal hostname of the request (the core
 * accepts only a verified portal domain), or the slug of the dev mirror
 * `/_portal/<slug>` (accepted by the core only with `ENVIRONMENT=dev`).
 */
export function portalRef(c: Context<{ Bindings: Env }>, host: EdgeHost): GatewayTenantRef {
  if (host.domainId === null) return { slug: host.tenantSlug };
  return { host: normalizeHost(new URL(c.req.url).hostname) };
}
