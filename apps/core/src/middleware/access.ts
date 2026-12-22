import {
  AUTH_POLICY,
  effectiveKeyPermissions,
  hashApiKey,
  looksLikeApiKey,
  sessionState,
  sha256Hex,
  slideSession,
} from '@amable/auth';
import {
  LEGACY_SALES_PERMISSIONS,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  type Permission,
} from '@amable/core';
import { APP_SCOPES } from '@amable/core/apps';
import { recordAppMetric } from '../apps/metrics';
import { ACCESS_TOKEN_PREFIX, resolveAccessToken } from '../apps/tokens';
import type { Context, MiddlewareHandler } from 'hono';
import { RATE_RULES } from '../auth/rate-limit';
import { clearSessionCookie, readSessionToken } from '../auth/sessions';
import {
  deleteSessionByHash,
  findApiKeyByHash,
  findSessionWithUser,
  findTenantById,
  findTenantWithRole,
  findUserById,
  setLastTenant,
  touchApiKey,
  touchSession,
} from '../auth/store';
import type { DurableObjectStubOf } from './tenant-db';
import type { AppEnv, AuthApp, AuthContext, TenantContext } from './context';
import { jsonError } from './errors';
import { defer } from './request';

/**
 * THE central access middleware. Every route that touches user or tenant data
 * goes through `requireAuth` → (`requireTenant`) → `requirePermission`. Tenant
 * Durable Objects are only reachable through `tenantDb(c)`, which requires a
 * verified tenant context.
 */

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function bearerToken(c: Context): string | null {
  const header = c.req.header('authorization');
  if (header === undefined) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

async function consumeApiQuota(
  c: Context<AppEnv>,
  id: string,
  units: number,
): Promise<number | null> {
  const { apiLimiter } = c.get('services');
  for (let remaining = units; remaining > 0; remaining -= 1) {
    const result = await apiLimiter.consume(RATE_RULES.apiKey, id);
    if (!result.allowed) return result.retryAfterMs;
  }
  return null;
}

type BeforeBearerQuota = (c: Context<AppEnv>, auth: AuthContext) => Promise<Response | null>;

async function resolveApiKey(
  c: Context<AppEnv>,
  token: string,
  units: number,
  beforeQuota: BeforeBearerQuota | undefined,
  agentKeys: boolean,
): Promise<
  | Extract<AuthContext, { kind: 'api_key' }>
  | { rateLimited: true; retryAfterMs: number }
  | Response
  | null
> {
  if (!looksLikeApiKey(token)) return null;
  const services = c.get('services');
  const key = await findApiKeyByHash(c.env.DB, await hashApiKey(token), services.now());
  if (key === null || key.createdBy === null || (key.kind !== 'api' && key.kind !== 'agent'))
    return null;
  const creator = await findUserById(c.env.DB, key.createdBy);
  if (creator === null || creator.disabledAt !== null) return null;
  const auth: Extract<AuthContext, { kind: 'api_key' }> = {
    kind: 'api_key',
    user: {
      id: creator.id,
      email: creator.email,
      name: creator.name,
      locale: creator.locale,
      theme: creator.theme,
      lastTenantId: creator.lastTenantId,
    },
    session: null,
    apiKey: {
      id: key.id,
      name: key.name,
      tenantId: key.tenantId,
      scopes: key.scopes.filter((s) => PERMISSION_SET.has(s)),
      createdBy: key.createdBy,
      kind: key.kind,
      policy: key.policy,
      expiresAt: key.expiresAt,
    },
  };
  if (beforeQuota !== undefined && (key.kind !== 'agent' || agentKeys)) {
    const failure = await beforeQuota(c, auth);
    if (failure !== null) return failure;
  }
  const retryAfterMs = await consumeApiQuota(c, key.id, units);
  if (retryAfterMs !== null) return { rateLimited: true, retryAfterMs };
  if (units > 0) await defer(c, touchApiKey(c.env.DB, key.id, services.now()));
  return auth;
}

const APP_SCOPE_SET: ReadonlySet<string> = new Set(APP_SCOPES);

type AppResolution =
  { ok: true; auth: AuthContext } | { ok: false; code: string; retryAfterMs?: number };

/** `Authorization: Bearer amb_app_…`: an active install, or one inside its cleanup window. */
async function resolveAppToken(
  c: Context<AppEnv>,
  token: string,
  units: number,
  beforeQuota: BeforeBearerQuota | undefined,
): Promise<AppResolution | Response> {
  const services = c.get('services');
  const resolved = await resolveAccessToken(c.env.DB, token, services.now());
  if (resolved === null) return { ok: false, code: 'invalid_app_token' };
  const { install } = resolved;
  if (install.status === 'paused') return { ok: false, code: 'app_paused' };
  if (install.status !== 'active' && install.status !== 'uninstalling')
    return { ok: false, code: 'invalid_app_token' };
  const cleanup = install.status === 'uninstalling';
  const auth: AuthContext = {
    kind: 'app',
    user: {
      id: `app:${install.appId}`,
      email: '',
      name: install.manifest.name,
      locale: 'en',
      theme: 'system',
      lastTenantId: install.tenantId,
    },
    session: null,
    apiKey: null,
    app: {
      installId: install.id,
      appId: install.appId,
      appName: install.manifest.name,
      source: install.source,
      tenantId: install.tenantId,
      scopes: cleanup ? [] : install.scopes.filter((s) => APP_SCOPE_SET.has(s)),
      apiVersion: install.apiVersion,
      cleanup,
    },
  };
  if (beforeQuota !== undefined) {
    const failure = await beforeQuota(c, auth);
    if (failure !== null) return failure;
  }
  const retryAfterMs = await consumeApiQuota(c, `app:${install.id}`, units);
  if (retryAfterMs !== null) return { ok: false, code: 'rate_limited', retryAfterMs };
  if (units > 0) {
    await defer(
      c,
      c.env.DB.prepare(`UPDATE app_tokens SET last_used_at = ? WHERE id = ?`)
        .bind(services.now(), resolved.tokenId)
        .run(),
    );
  }
  return { ok: true, auth };
}

type SessionResolution =
  { ok: true; auth: AuthContext } | { ok: false; code: 'unauthenticated' | 'session_expired' };

async function resolveSession(c: Context<AppEnv>, readOnly = false): Promise<SessionResolution> {
  const token = readSessionToken(c);
  if (token === undefined || token.length < 20 || token.length > 128) {
    return { ok: false, code: 'unauthenticated' };
  }
  const hash = await sha256Hex(token);
  const { session, user } = await findSessionWithUser(c.env.DB, hash);
  if (session === null) return { ok: false, code: 'unauthenticated' };
  const now = c.get('services').now();
  if (sessionState(session, now) !== 'valid') {
    if (!readOnly) await deleteSessionByHash(c.env.DB, hash);
    return { ok: false, code: 'session_expired' };
  }
  if (user === null || user.disabledAt !== null) {
    if (!readOnly) await deleteSessionByHash(c.env.DB, hash);
    return { ok: false, code: 'unauthenticated' };
  }
  const slide = readOnly ? null : slideSession(session, now);
  if (slide !== null)
    await defer(c, touchSession(c.env.DB, hash, slide.lastSeenAt, slide.expiresAt));
  return {
    ok: true,
    auth: {
      kind: 'session',
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        locale: user.locale,
        theme: user.theme,
        lastTenantId: user.lastTenantId,
      },
      session: { publicId: session.publicId, hash, stepUpAt: session.stepUpAt },
      apiKey: null,
    },
  };
}

/** Records an app's actual REST request, including in-process MCP dispatches. */
export async function withAppApiMetrics(
  c: Context<AppEnv>,
  app: AuthApp,
  next: () => Promise<void>,
): Promise<void> {
  const { now } = c.get('services');
  const started = now();
  await next();
  await defer(
    c,
    recordAppMetric(c.env.DB, {
      installId: app.installId,
      kind: 'api',
      ok: c.res.status < 500 && c.res.status !== 429,
      durationMs: now() - started,
      nowMs: started,
    }),
  );
  c.res.headers.set('Amable-Api-Version', app.apiVersion);
  c.res.headers.set('Amable-Granted-Scopes', app.scopes.join(' '));
  c.res.headers.set('RateLimit-Policy', `${String(RATE_RULES.apiKey.limit)};w=60`);
}

/**
 * Resolves the caller: session cookie, or `Authorization: Bearer amb_live_…`
 * when `apiKey: true`. 401 otherwise.
 */
export function requireAuth(
  options: {
    apiKey?: boolean;
    agentKeys?: boolean;
    rateLimitUnits?: number;
    recordAppMetrics?: boolean;
    /** Resolve the session without sliding or cleaning it up. */
    readOnlySession?: boolean;
    /** A bearer gate that runs after credential validation and before shared quota is charged. */
    beforeBearerQuota?: BeforeBearerQuota;
  } = {},
): MiddlewareHandler<AppEnv> {
  const units = options.rateLimitUnits ?? 1;
  return async (c, next) => {
    if (c.get('auth') !== undefined) return next();
    const bearer = bearerToken(c);
    if (bearer !== null) {
      if (options.apiKey !== true) return jsonError(c, 401, 'api_key_not_allowed');
      if (bearer.startsWith(ACCESS_TOKEN_PREFIX)) {
        const app = await resolveAppToken(c, bearer, units, options.beforeBearerQuota);
        if (app instanceof Response) return app;
        if (!app.ok) {
          if (app.retryAfterMs !== undefined)
            c.header('Retry-After', String(Math.max(1, Math.ceil(app.retryAfterMs / 1000))));
          c.header('RateLimit-Policy', `${String(RATE_RULES.apiKey.limit)};w=60`);
          return jsonError(c, app.code === 'rate_limited' ? 429 : 401, app.code);
        }
        c.set('auth', app.auth);
        if (app.auth.kind === 'app' && options.recordAppMetrics !== false) {
          return withAppApiMetrics(c, app.auth.app, next);
        }
        return next();
      }
      const auth = await resolveApiKey(
        c,
        bearer,
        units,
        options.beforeBearerQuota,
        options.agentKeys === true,
      );
      if (auth instanceof Response) return auth;
      if (auth === null) return jsonError(c, 401, 'invalid_api_key');
      if ('rateLimited' in auth) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(auth.retryAfterMs / 1000))));
        c.header('RateLimit-Policy', `${String(RATE_RULES.apiKey.limit)};w=60`);
        return jsonError(c, 429, 'rate_limited');
      }
      if (auth.apiKey.kind === 'agent' && options.agentKeys !== true)
        return jsonError(c, 403, 'agent_key_mcp_only');
      c.set('auth', auth);
      return next();
    }
    const resolved = await resolveSession(c, options.readOnlySession);
    if (!resolved.ok) {
      clearSessionCookie(c);
      return jsonError(c, 401, resolved.code);
    }
    c.set('auth', resolved.auth);
    return next();
  };
}

function buildTenantContext(
  tenant: { id: string; slug: string; name: string },
  mcpDisabledAt: number | null,
  role: TenantContext['role'],
  permissions: ReadonlySet<Permission>,
  salesWorkspaceEnabled = false,
): TenantContext {
  return {
    tenant,
    mcpDisabledAt,
    role,
    permissions,
    salesWorkspaceEnabled,
    can: (p) => permissions.has(p),
  };
}

/**
 * Resolves `:slug` → tenant and verifies membership (or that the API key
 * belongs to that tenant). Unknown tenant and "not a member" are the same 404,
 * so tenants cannot be enumerated. The tenant id is never taken from the client.
 */
export function requireTenant({
  rememberSelection = true,
}: { rememberSelection?: boolean } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (auth === undefined) throw new Error('requireTenant() used without requireAuth()');
    if (c.get('tenant') !== undefined) return next();
    const slug = c.req.param('slug');
    if (slug === undefined || !SLUG_RE.test(slug)) return jsonError(c, 404, 'tenant_not_found');
    return bindTenant(c, auth, slug, next, rememberSelection);
  };
}

/**
 * Workspace of the API key itself (no slug in the path: `/api/v1/…`). Only
 * API keys; same effective permissions as {@link requireTenant}.
 */
export function requireKeyTenant(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (auth === undefined) throw new Error('requireKeyTenant() used without requireAuth()');
    if (auth.kind !== 'api_key') return jsonError(c, 401, 'api_key_required');
    const tenant = await findTenantById(c.env.DB, auth.apiKey.tenantId);
    if (tenant === null) return jsonError(c, 401, 'invalid_api_key');
    return bindTenant(c, auth, tenant.slug, next);
  };
}

async function bindTenant(
  c: Context<AppEnv>,
  auth: AuthContext,
  slug: string,
  next: () => Promise<void>,
  rememberSelection = true,
) {
  const userId =
    auth.kind === 'app' ? null : auth.kind === 'api_key' ? auth.apiKey.createdBy : auth.user.id;
  const found = await findTenantWithRole(c.env.DB, slug, userId);
  if (found === null) return jsonError(c, 404, 'tenant_not_found');
  const { tenant, role, mcpDisabledAt } = found;

  if (auth.kind === 'app') {
    if (auth.app.tenantId !== tenant.id) return jsonError(c, 404, 'tenant_not_found');
    const permissions = new Set(
      auth.app.scopes.filter((s): s is Permission => PERMISSION_SET.has(s)),
    );
    c.set('tenant', buildTenantContext(tenant, mcpDisabledAt, 'viewer', permissions));
    return next();
  }

  if (auth.kind === 'api_key') {
    if (auth.apiKey.tenantId !== tenant.id) return jsonError(c, 404, 'tenant_not_found');
    const creatorRole = role;
    if (creatorRole === null) return jsonError(c, 401, 'invalid_api_key');
    const salesWorkspaceEnabled =
      creatorRole === 'sales'
        ? await readSalesWorkspaceEnabled(c, tenant.id, userId, creatorRole)
        : false;
    const rolePermissions =
      creatorRole === 'sales' && !salesWorkspaceEnabled
        ? LEGACY_SALES_PERMISSIONS
        : ROLE_PERMISSIONS[creatorRole];
    const permissions = effectiveKeyPermissions(
      auth.apiKey.scopes as readonly Permission[],
      rolePermissions,
    );
    c.set(
      'tenant',
      buildTenantContext(tenant, mcpDisabledAt, creatorRole, permissions, salesWorkspaceEnabled),
    );
    return next();
  }

  if (role === null) return jsonError(c, 404, 'tenant_not_found');
  const salesWorkspaceEnabled =
    role === 'sales' ? await readSalesWorkspaceEnabled(c, tenant.id, userId, role) : false;
  const rolePermissions =
    role === 'sales' && !salesWorkspaceEnabled ? LEGACY_SALES_PERMISSIONS : ROLE_PERMISSIONS[role];
  c.set(
    'tenant',
    buildTenantContext(
      tenant,
      mcpDisabledAt,
      role,
      new Set(rolePermissions),
      salesWorkspaceEnabled,
    ),
  );
  if (rememberSelection && auth.user.lastTenantId !== tenant.id) {
    await defer(c, setLastTenant(c.env.DB, auth.user.id, tenant.id));
  }
  return next();
}

async function readSalesWorkspaceEnabled(
  c: Context<AppEnv>,
  tenantId: string,
  userId: string | null,
  role: 'sales',
): Promise<boolean> {
  const stub = c.env.TENANT_DB.get(c.env.TENANT_DB.idFromName(tenantId));
  const result = await stub.crm(
    'sales.settings.get',
    { type: 'user', id: userId, role, canReadSensitive: false },
    undefined,
  );
  if (!('value' in result)) throw new Error('could not load sales workspace settings');
  return (result.value as { enabled?: unknown }).enabled === true;
}

/** Resolves a session cookie when present and valid; never rejects (public routes). */
export function optionalAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get('auth') === undefined && readSessionToken(c) !== undefined) {
      const resolved = await resolveSession(c);
      if (resolved.ok) c.set('auth', resolved.auth);
    }
    return next();
  };
}

/** 403 unless the verified tenant context grants every listed permission. */
export function requirePermission(...required: Permission[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const tenant = c.get('tenant');
    if (tenant === undefined) throw new Error('requirePermission() used without requireTenant()');
    const missing = required.filter((p) => !tenant.permissions.has(p));
    if (missing.length > 0) return jsonError(c, 403, 'forbidden', { missing });
    return next();
  };
}

/** At least one of `anyOf` (on top of the route's own permission). */
export function requireAnyPermission(anyOf: readonly Permission[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const tenant = c.get('tenant');
    if (tenant === undefined)
      throw new Error('requireAnyPermission() used without requireTenant()');
    if (!anyOf.some((p) => tenant.permissions.has(p)))
      return jsonError(c, 403, 'forbidden', { missing: [...anyOf] });
    return next();
  };
}

/**
 * Sensitive actions require a recently re-entered second factor
 * (POST /api/auth/step-up/*). API keys can never satisfy a step-up.
 */
export function requireStepUp(
  maxAgeMs: number = AUTH_POLICY.stepUpMaxAgeMs,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (auth === undefined) throw new Error('requireStepUp() used without requireAuth()');
    if (auth.kind !== 'session') return jsonError(c, 403, 'session_required');
    const at = auth.session.stepUpAt;
    if (at === null || c.get('services').now() - at > maxAgeMs) {
      return jsonError(c, 403, 'step_up_required');
    }
    return next();
  };
}

/**
 * Step-up for browser sessions on actions that reveal or replace secrets
 * (webhook and signing secrets, domains): a stolen cookie alone is not enough.
 * API keys and apps pass: they are explicit integrations bounded by their scopes.
 */
export function requireStepUpForSession(
  maxAgeMs: number = AUTH_POLICY.stepUpMaxAgeMs,
): MiddlewareHandler<AppEnv> {
  const sessionGuard = requireStepUp(maxAgeMs);
  return async (c, next) => {
    const kind = c.get('auth')?.kind;
    if (kind === 'api_key' || kind === 'app') return next();
    return sessionGuard(c, next);
  };
}

/** `requireStepUpForSession` only for requests `when` flags (e.g. a PATCH that replaces a secret). */
export function requireStepUpForSessionWhen(
  when: (c: Context<AppEnv>) => boolean | Promise<boolean>,
  maxAgeMs: number = AUTH_POLICY.stepUpMaxAgeMs,
): MiddlewareHandler<AppEnv> {
  const guard = requireStepUpForSession(maxAgeMs);
  return async (c, next) => ((await when(c)) ? guard(c, next) : next());
}

export function getAuth(c: Context<AppEnv>): AuthContext {
  const auth = c.get('auth');
  if (auth === undefined) throw new Error('getAuth() used on a route without requireAuth()');
  return auth;
}

/** Same as getAuth but narrowed to cookie sessions (403 handled by the caller's guard). */
export function getSessionAuth(c: Context<AppEnv>): Extract<AuthContext, { kind: 'session' }> {
  const auth = getAuth(c);
  if (auth.kind !== 'session') throw new Error('route requires a session, got an API key');
  return auth;
}

export function getTenant(c: Context<AppEnv>): TenantContext {
  const tenant = c.get('tenant');
  if (tenant === undefined) throw new Error('getTenant() used on a route without requireTenant()');
  return tenant;
}

/** Only sessions (not API keys) may pass — for account and admin-only flows. */
export function requireSession(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (getAuth(c).kind !== 'session') return jsonError(c, 403, 'session_required');
    return next();
  };
}

/** TenantDb Durable Object stub of the verified tenant — the only sanctioned way to reach it. */
export function tenantDb(c: Context<AppEnv>): DurableObjectStubOf {
  const { tenant } = getTenant(c);
  return c.env.TENANT_DB.get(c.env.TENANT_DB.idFromName(tenant.id));
}
