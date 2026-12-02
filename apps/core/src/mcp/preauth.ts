import type { MiddlewareHandler } from 'hono';
import { findTenantBySlug } from '../auth/store';
import { withAppApiMetrics } from '../middleware/access';
import type { AppEnv, AuthContext, TenantContext } from '../middleware/context';
import { registerMcpCacheMask } from './result';
import { agentPolicy } from './risk';

export interface VerifiedCaller {
  readonly auth: AuthContext;
  readonly tenant: TenantContext;
}

const callers = new WeakMap<
  Request,
  { caller: VerifiedCaller; responseSecrets: readonly string[] }
>();

/** Grants a single internal dispatch the caller already verified at the MCP boundary. */
export function handOff(
  request: Request,
  caller: VerifiedCaller,
  responseSecrets: readonly string[] = [],
): void {
  callers.set(request, { caller, responseSecrets });
}

/** Accepts an in-process hand-off only on the matching v2 workspace. */
export function preAuthenticated(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const request = c.req.raw;
    const grant = callers.get(request);
    if (grant === undefined) return next();
    callers.delete(request);

    const slug = c.req.param('slug');
    const { caller, responseSecrets } = grant;
    const workspace = caller.tenant.tenant;
    if (slug === undefined) return next();
    if (slug !== workspace.slug && (await findTenantBySlug(c.env.DB, slug))?.id !== workspace.id)
      return next();

    c.set('auth', caller.auth);
    c.set('tenant', caller.tenant);
    c.set('mcpDispatch', true);
    const policy = agentPolicy(caller.auth);
    if (policy !== null && policy.outbound !== 'allow') c.set('suppressOutbound', true);
    registerMcpCacheMask(request, responseSecrets);
    if (caller.auth.kind === 'app') return withAppApiMetrics(c, caller.auth.app, next);
    return next();
  };
}
