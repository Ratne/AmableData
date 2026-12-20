import {
  AUTH_POLICY,
  generateApiKey,
  randomToken,
  scopesExceedingRole,
  sha256Hex,
} from '@amable/auth';
import {
  AGENT_FORBIDDEN_SCOPES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLES,
  type Role,
} from '@amable/core';
import { resolveLocale, t } from '@amable/i18n';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { isValid as isUlid } from 'ulid';
import { z } from 'zod';
import {
  getAuth,
  getSessionAuth,
  getTenant,
  requirePermission,
  requireSession,
  requireStepUp,
  requireStepUpForSession,
} from '../../middleware/access';
import { callCrm, CrmHttpError } from '../../crm/api/core';
import { listMcpCalls } from '../../mcp/log';
import { audit } from '../../middleware/audit';
import type { AppEnv } from '../../middleware/context';
import { jsonError } from '../../middleware/errors';
import { clientIp, defer } from '../../middleware/request';
import { appOrigin } from '../../middleware/security';
import { parseJson } from '../../middleware/validate';
import { sendSystemEmail } from '../emails';
import { enforceLimit } from '../helpers';
import { RATE_RULES } from '../rate-limit';
import {
  findMembership,
  findTenantApiKey,
  findUserById,
  insertApiKey,
  insertInvite,
  listApiKeys,
  listAudit,
  listMembers,
  listPendingInvites,
  normalizeEmail,
  removeMembership,
  revokeApiKey,
  revokeInvite,
  setTenantMcpAccess,
  updateApiKey,
  updateMembershipRole,
  type ApiKeyRow,
  type AuditEntry,
} from '../store';

/**
 * Tenant administration, mounted at /api/t/:slug (guards requireAuth +
 * requireTenant are applied by app.ts for the whole /t/:slug/* subtree).
 */
export const tenantAdminRoutes = new Hono<AppEnv>();

/** Who am I in this tenant — the UI hides what `permissions` does not grant. */
tenantAdminRoutes.get('/me', (c) => {
  const { tenant, role, permissions } = getTenant(c);
  return c.json({ tenant, role, permissions: [...permissions] });
});

const requireMcpAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { role } = getTenant(c);
  if (role !== 'owner' && role !== 'admin') return jsonError(c, 403, 'forbidden');
  return next();
};

const mcpAccessBody = z.strictObject({ enabled: z.boolean() });
const requireMcpStepUp = requireStepUp();

tenantAdminRoutes.get('/mcp-access', requireSession(), requireMcpAdmin, (c) => {
  return c.json({ enabled: getTenant(c).mcpDisabledAt === null });
});

tenantAdminRoutes.put('/mcp-access', requireSession(), requireMcpAdmin, async (c) => {
  const { enabled } = await parseJson(c, mcpAccessBody);
  if (enabled) {
    const failure = await requireMcpStepUp(c, () => Promise.resolve());
    if (failure instanceof Response) return failure;
  }
  await setTenantMcpAccess(c.env.DB, {
    tenantId: getTenant(c).tenant.id,
    enabled,
    actorUserId: getSessionAuth(c).user.id,
    ip: clientIp(c),
    now: c.get('services').now(),
  });
  return c.json({ enabled });
});

const requireOutboundHoldOwner: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (getTenant(c).role !== 'owner') return jsonError(c, 403, 'forbidden');
  return next();
};

const outboundHoldPath = '/mcp-outbound-hold';
const outboundHoldApproval = z.strictObject({ generation: z.int().nonnegative() });

tenantAdminRoutes.get(outboundHoldPath, requireSession(), requireOutboundHoldOwner, async (c) =>
  c.json(await callCrm(c, 'workspace.outboundHold.status', {})),
);

tenantAdminRoutes.post(
  outboundHoldPath,
  requireSession(),
  requireOutboundHoldOwner,
  requireMcpStepUp,
  async (c) => {
    const body = await parseJson(c, outboundHoldApproval);
    // Record the owner's intent durably before approving in the workspace DO.
    await audit(c, 'tenant.mcp_outbound_hold_approval_requested', {
      details: { generation: body.generation },
    });
    try {
      return c.json(await callCrm(c, 'workspace.outboundHold.approve', body));
    } catch (error) {
      if (error instanceof CrmHttpError && error.shape.code === 'conflict') {
        const restoring = error.shape.details?.some((detail) => detail.path === 'restore');
        return jsonError(
          c,
          409,
          restoring ? 'outbound_hold_restore_in_progress' : 'outbound_hold_generation_changed',
        );
      }
      throw error;
    }
  },
);

/** Minimal member directory (assignment pickers) — any member. */
tenantAdminRoutes.get('/directory', async (c) => {
  const members = await listMembers(c.env.DB, getTenant(c).tenant.id);
  return c.json({ members: members.map((m) => ({ id: m.userId, name: m.name ?? m.email })) });
});

// --- members ------------------------------------------------------------------------------

tenantAdminRoutes.get('/members', requirePermission('users:manage'), async (c) => {
  const members = await listMembers(c.env.DB, getTenant(c).tenant.id);
  return c.json({ members });
});

/**
 * Role rules: only owners may touch owners or grant ownership (tenant:transfer);
 * there is always at least one owner (enforced in SQL).
 */
function canManageRole(actorRole: Role, targetCurrent: Role | null, targetNext: Role | null) {
  const touchesOwner = targetCurrent === 'owner' || targetNext === 'owner';
  return !touchesOwner || ROLE_PERMISSIONS[actorRole].includes('tenant:transfer');
}

tenantAdminRoutes.patch(
  '/members/:userId',
  requirePermission('users:manage'),
  requireStepUp(),
  async (c) => {
    const body = await parseJson(c, z.strictObject({ role: z.enum(ROLES) }));
    const { tenant, role: actorRole } = getTenant(c);
    const userId = c.req.param('userId');
    const current = await findMembership(c.env.DB, userId, tenant.id);
    if (current === null) return jsonError(c, 404, 'member_not_found');
    if (!canManageRole(actorRole, current, body.role)) return jsonError(c, 403, 'forbidden');
    if (current === body.role) return c.json({ ok: true });
    if (current === 'sales' && body.role !== 'sales') {
      await callCrm(c, 'sales.membership.deactivate', { user_id: userId });
    }
    if (!(await updateMembershipRole(c.env.DB, tenant.id, userId, body.role))) {
      return jsonError(c, 409, 'last_owner');
    }
    await audit(c, 'tenant.member_role_changed', {
      target: userId,
      details: { from: current, to: body.role },
    });
    const member = await findUserById(c.env.DB, userId);
    if (member !== null) {
      const locale = resolveLocale(member.locale);
      await defer(
        c,
        sendSystemEmail(c.get('services'), member.email, locale, 'role_changed', {
          tenant: tenant.name,
          role: t(locale, `roles.${body.role}`),
        }),
      );
    }
    return c.json({ ok: true });
  },
);

tenantAdminRoutes.delete(
  '/members/:userId',
  requirePermission('users:manage'),
  requireStepUp(),
  async (c) => {
    const { tenant, role: actorRole } = getTenant(c);
    const userId = c.req.param('userId');
    const current = await findMembership(c.env.DB, userId, tenant.id);
    if (current === null) return jsonError(c, 404, 'member_not_found');
    if (!canManageRole(actorRole, current, null)) return jsonError(c, 403, 'forbidden');
    if (current === 'sales') {
      await callCrm(c, 'sales.membership.deactivate', { user_id: userId });
    }
    if (!(await removeMembership(c.env.DB, tenant.id, userId))) {
      return jsonError(c, 409, 'last_owner');
    }
    // Access ends immediately: membership is checked on every request.
    await audit(c, 'tenant.member_removed', { target: userId });
    return c.json({ ok: true });
  },
);

tenantAdminRoutes.post('/leave', requireSession(), async (c) => {
  const { tenant } = getTenant(c);
  const auth = getSessionAuth(c);
  if (getTenant(c).role === 'sales') {
    await callCrm(c, 'sales.membership.deactivate', { user_id: auth.user.id });
  }
  if (!(await removeMembership(c.env.DB, tenant.id, auth.user.id))) {
    return jsonError(c, 409, 'last_owner');
  }
  await audit(c, 'tenant.member_left', { target: auth.user.id });
  return c.json({ ok: true });
});

// --- invites ------------------------------------------------------------------------------

tenantAdminRoutes.get('/invites', requirePermission('users:manage'), async (c) => {
  const invites = await listPendingInvites(
    c.env.DB,
    getTenant(c).tenant.id,
    c.get('services').now(),
  );
  return c.json({
    invites: invites.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      createdAt: i.createdAt,
      expiresAt: i.expiresAt,
    })),
  });
});

tenantAdminRoutes.post(
  '/invites',
  requirePermission('users:manage'),
  requireStepUp(),
  async (c) => {
    const body = await parseJson(
      c,
      z.strictObject({ email: z.string().trim().max(320).pipe(z.email()), role: z.enum(ROLES) }),
    );
    const services = c.get('services');
    const { tenant, role: actorRole } = getTenant(c);
    if (!canManageRole(actorRole, null, body.role)) return jsonError(c, 403, 'forbidden');
    await enforceLimit(services.limiter, RATE_RULES.invitesTenant, tenant.id);
    const inviter = getAuth(c).user;
    const email = normalizeEmail(body.email);
    const token = randomToken(32);
    const now = services.now();
    // Invitations go out in the workspace language (Settings > General), else the inviter's, until the invitee picks one.
    const workspaceLanguage = await callCrm(c, 'workspace.settings.get', {}).then(
      (settings) => settings.language,
      () => null,
    );
    const locale = resolveLocale(workspaceLanguage ?? inviter.locale);
    const id = await insertInvite(c.env.DB, {
      tenantId: tenant.id,
      email,
      role: body.role,
      invitedBy: inviter.id,
      locale,
      createdAt: now,
      expiresAt: now + AUTH_POLICY.inviteTtlMs,
      tokenHash: await sha256Hex(token),
    });
    await audit(c, 'tenant.invite_created', { target: id, details: { role: body.role } });
    await defer(
      c,
      sendSystemEmail(services, email, locale, 'invite', {
        tenant: tenant.name,
        inviter: inviter.name ?? inviter.email,
        role: t(locale, `roles.${body.role}`),
        url: `${appOrigin(c)}/invite#token=${token}`,
        days: Math.round(AUTH_POLICY.inviteTtlMs / 86_400_000),
      }),
    );
    return c.json({ id }, 201);
  },
);

tenantAdminRoutes.delete(
  '/invites/:id',
  requirePermission('users:manage'),
  requireStepUpForSession(),
  async (c) => {
    const { tenant } = getTenant(c);
    const id = c.req.param('id');
    if (!(await revokeInvite(c.env.DB, tenant.id, id, c.get('services').now()))) {
      return jsonError(c, 404, 'invite_not_found');
    }
    await audit(c, 'tenant.invite_revoked', { target: id });
    return c.json({ ok: true });
  },
);

// --- API keys -----------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const DEFAULT_AGENT_EXPIRY_DAYS = 90;
const classMode = z.enum(['deny', 'allow', 'confirm']).optional();
const policySchema = z.strictObject({
  publish: classMode,
  outbound: classMode,
  irreversible: classMode,
  money: classMode,
  admin: classMode,
});
const keyFields = z.strictObject({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().optional(),
  scopes: z.array(z.enum(PERMISSIONS)).min(1).max(PERMISSIONS.length),
  expires_in_days: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).optional(),
  policy: policySchema.optional(),
});
const createKeySchema = keyFields
  .extend({ kind: z.enum(['api', 'agent']).default('api') })
  .refine((body) => body.kind === 'agent' || body.policy === undefined, { path: ['policy'] });
const updateKeySchema = keyFields.partial().refine((body) => Object.keys(body).length > 0);

function storedPolicy(value: string | null) {
  if (value === null) return null;
  try {
    return policySchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

function keyView({ tenantId: _tenantId, policy, ...key }: ApiKeyRow) {
  return { ...key, policy: storedPolicy(policy) };
}

function keyStatus(key: ApiKeyRow, creatorActive: boolean, now: number) {
  if (key.revokedAt !== null) return 'revoked';
  if (key.expiresAt !== null && key.expiresAt <= now) return 'expired';
  return creatorActive ? 'active' : 'creator_inactive';
}

function keyAudit(c: Context<AppEnv>, action: string, details: AuditEntry['details']): AuditEntry {
  return {
    tenantId: getTenant(c).tenant.id,
    actorUserId: getSessionAuth(c).user.id,
    actorType: 'user',
    action,
    target: null,
    details,
    ip: clientIp(c),
    now: c.get('services').now(),
  };
}

const classRank = { deny: 0, confirm: 1, allow: 2 } as const;
type KeyPolicy = z.infer<typeof policySchema>;

function broadensPolicy(next: KeyPolicy | undefined, previous: KeyPolicy | null): boolean {
  if (next === undefined) return false;
  return (Object.keys(next) as Array<keyof KeyPolicy>).some(
    (key) => classRank[next[key] ?? 'deny'] > classRank[previous?.[key] ?? 'deny'],
  );
}

tenantAdminRoutes.get(
  '/api-keys',
  requirePermission('api_keys:manage'),
  requireStepUp(),
  async (c) => {
    const keys = await listApiKeys(c.env.DB, getTenant(c).tenant.id);
    const now = c.get('services').now();
    return c.json({
      apiKeys: keys.map(({ creatorActive, ...key }) => ({
        ...keyView(key),
        status: keyStatus(key, creatorActive, now),
      })),
    });
  },
);

tenantAdminRoutes.post(
  '/api-keys',
  requirePermission('api_keys:manage'),
  requireStepUp(),
  async (c) => {
    const body = await parseJson(c, createKeySchema);
    const { tenant, permissions } = getTenant(c);
    const auth = getSessionAuth(c);
    const scopes = [...new Set(body.scopes)];
    if (body.kind === 'agent') {
      const forbidden = scopes.filter((scope) => AGENT_FORBIDDEN_SCOPES.includes(scope));
      if (forbidden.length > 0)
        return jsonError(c, 403, 'scope_not_allowed_for_agent', { scopes: forbidden });
    }
    // A key can never be broader than the role of whoever creates it.
    const exceeding = scopesExceedingRole(scopes, permissions);
    if (exceeding.length > 0) {
      return jsonError(c, 403, 'scope_exceeds_role', { scopes: exceeding });
    }
    const generated = await generateApiKey(body.kind);
    const now = c.get('services').now();
    const days =
      body.expires_in_days === undefined && body.kind === 'agent'
        ? DEFAULT_AGENT_EXPIRY_DAYS
        : body.expires_in_days;
    const policy = body.kind === 'agent' ? (body.policy ?? {}) : null;
    const id = await insertApiKey(
      c.env.DB,
      {
        tenantId: tenant.id,
        name: body.name,
        prefix: generated.prefix,
        hash: generated.hash,
        scopes,
        createdBy: auth.user.id,
        now,
        kind: body.kind,
        description: body.description ?? null,
        expiresAt: days == null ? null : now + days * DAY_MS,
        policy: policy === null ? null : JSON.stringify(policy),
      },
      keyAudit(c, 'tenant.api_key_created', {
        name: body.name,
        kind: body.kind,
        scopes: scopes.join(','),
        classes: Object.entries(policy ?? {})
          .filter(([, mode]) => mode !== 'deny')
          .map(([name, mode]) => `${name}:${mode}`)
          .join(','),
      }),
    );
    // Shown exactly once.
    return c.json({ id, key: generated.key, prefix: generated.prefix, scopes }, 201);
  },
);

tenantAdminRoutes.patch(
  '/api-keys/:id',
  requirePermission('api_keys:manage'),
  requireStepUp(),
  async (c) => {
    const body = await parseJson(c, updateKeySchema);
    const { tenant, permissions } = getTenant(c);
    const key = await findTenantApiKey(c.env.DB, tenant.id, c.req.param('id'));
    if (key === null) return jsonError(c, 404, 'api_key_not_found');
    if (key.kind !== 'agent' && body.policy !== undefined)
      return jsonError(c, 422, 'validation_failed', { fields: ['policy'] });

    const scopes = body.scopes === undefined ? undefined : [...new Set(body.scopes)];
    if (scopes !== undefined && key.kind === 'agent') {
      const forbidden = scopes.filter((scope) => AGENT_FORBIDDEN_SCOPES.includes(scope));
      if (forbidden.length > 0)
        return jsonError(c, 403, 'scope_not_allowed_for_agent', { scopes: forbidden });
    }
    const days = body.expires_in_days;
    const expiresAt = days == null ? days : c.get('services').now() + days * DAY_MS;
    const extendsExpiry =
      key.expiresAt !== null &&
      expiresAt !== undefined &&
      (expiresAt === null || expiresAt > key.expiresAt);
    if (
      extendsExpiry ||
      broadensPolicy(body.policy, storedPolicy(key.policy)) ||
      scopes?.some((scope) => !key.scopes.includes(scope)) === true
    ) {
      const exceeding = scopesExceedingRole(scopes ?? key.scopes, permissions);
      if (exceeding.length > 0)
        return jsonError(c, 403, 'scope_exceeds_role', { scopes: exceeding });
    }

    const updated = await updateApiKey(
      c.env.DB,
      key,
      {
        name: body.name,
        description: body.description,
        expiresAt,
        policy: body.policy === undefined ? undefined : JSON.stringify(body.policy),
        scopes,
      },
      keyAudit(c, 'tenant.api_key_updated', { fields: Object.keys(body).join(',') }),
    );
    if (updated === null) return jsonError(c, 409, 'api_key_changed');
    return c.json({ apiKey: keyView(updated) });
  },
);

tenantAdminRoutes.delete(
  '/api-keys/:id',
  requirePermission('api_keys:manage'),
  requireStepUp(),
  async (c) => {
    const { tenant } = getTenant(c);
    const id = c.req.param('id');
    const revoked = await revokeApiKey(
      c.env.DB,
      tenant.id,
      id,
      c.get('services').now(),
      getSessionAuth(c).user.id,
    );
    if (!revoked) {
      return jsonError(c, 404, 'api_key_not_found');
    }
    await audit(c, 'tenant.api_key_revoked', { target: id });
    return c.json({ ok: true });
  },
);

const callFiltersSchema = z.object({
  outcome: z.enum(['ok', 'error', 'denied', 'declined']).optional(),
  risk_class: z
    .enum(['read', 'write', 'publish', 'outbound', 'irreversible', 'money', 'admin', 'secret'])
    .optional(),
});

tenantAdminRoutes.get('/api-keys/:id/calls', requirePermission('api_keys:manage'), async (c) => {
  const { tenant } = getTenant(c);
  const id = c.req.param('id');
  const cursor = c.req.query('cursor')?.toUpperCase() ?? null;
  if (cursor !== null && (!isUlid(cursor) || cursor[0]! > '7'))
    return jsonError(c, 422, 'invalid_cursor');
  const key = await c.env.DB.prepare('SELECT 1 FROM api_keys WHERE tenant_id = ? AND id = ?')
    .bind(tenant.id, id)
    .first();
  if (key === null) return jsonError(c, 404, 'api_key_not_found');
  const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit'))) || 50, 1), 200);
  const filters = callFiltersSchema.safeParse(c.req.query());
  if (!filters.success) return jsonError(c, 422, 'validation_failed');
  return c.json(await listMcpCalls(c.env.DB, tenant.id, id, cursor, limit, filters.data));
});

// --- audit log ------------------------------------------------------------------------------

tenantAdminRoutes.get('/audit', requirePermission('audit:read'), async (c) => {
  const cursor = c.req.query('cursor')?.toUpperCase() ?? null;
  const actorKeyId = c.req.query('actor_key_id')?.toUpperCase() ?? null;
  if (cursor !== null && (!isUlid(cursor) || cursor[0]! > '7'))
    return jsonError(c, 422, 'invalid_cursor');
  if (actorKeyId !== null && !isUlid(actorKeyId)) {
    return jsonError(c, 422, 'validation_failed', { fields: ['actor_key_id'] });
  }
  const before = Number(c.req.query('before'));
  const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit'))) || 50, 1), 200);
  const entries = await listAudit(c.env.DB, getTenant(c).tenant.id, {
    before: Number.isFinite(before) && before > 0 ? before : null,
    cursor,
    actorKeyId,
    limit: limit + 1,
  });
  const nextCursor = entries.length > limit ? entries[limit - 1]!.id : null;
  return c.json({ entries: entries.slice(0, limit), next_cursor: nextCursor });
});
