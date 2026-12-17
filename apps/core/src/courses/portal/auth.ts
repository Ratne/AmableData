import { LOCALES } from '@amable/i18n/locale';
import {
  AUTH_POLICY,
  checkPasswordPolicy,
  randomToken,
  sha256Hex,
  type RateLimitRule,
} from '@amable/auth';
import { ulid } from 'ulid';
import { z } from 'zod';
import { accountKey, verifyPasswordUniform } from '../../auth/helpers';
import { getAuthServices, type AuthServices } from '../../auth/services';
import { insertAudit } from '../../auth/store';
import { edgeOrigin, type Env } from '../../env';
import { GatewayError, type GatewayContext } from '../../public/context';
import {
  normalizePortalEmail,
  PORTAL_LINK_TTL_MS,
  type PortalSessionInfo,
  type PortalSessionStart,
} from './identity';
import { portalEmail } from './messages';

/**
 * Worker side of the student portal authentication (spec §5.4), for the
 * gateway handlers of the portal ops: input validation, rate limits (D1
 * limiter, keys per tenant, addresses only as `accountKey` hashes),
 * Turnstile, tokens (random, only their SHA-256 reaches the TenantDb),
 * Argon2id, emails and audit. The TenantDb ops live in `./identity.ts`.
 *
 * Session tokens travel only between these functions and the edge (which
 * keeps them in the `__Host-psid` cookie): every function takes the current
 * cookie value and returns the new token when it issues one.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const PORTAL_RATE_RULES = {
  /** Magic link requests per address (silently dropped above it). */
  linkAccount: { name: 'portal_link_account', limit: 5, windowMs: HOUR },
  /** Magic link requests per IP (429). */
  linkIp: { name: 'portal_link_ip', limit: 20, windowMs: HOUR },
  /** Password attempts per address, from any IP. */
  passwordAccount: { name: 'portal_password_account', limit: 10, windowMs: 15 * MINUTE },
  /**
   * Password set/change calls per contact that reach the policy check: each one
   * costs a breach lookup, Argon2id and a `password_changed` email, also in
   * the link window where `current` is not asked.
   */
  passwordSet: { name: 'portal_password_set', limit: 5, windowMs: HOUR },
  /** Logins per IP (password and link consume); a class behind one NAT stays well below. */
  loginIp: { name: 'portal_login_ip', limit: 60, windowMs: 15 * MINUTE },
  /** Failed password logins (per address and per IP): Turnstile after `turnstileAfterFailedLogins`. */
  loginFailures: { name: 'portal_login_fail', limit: 1_000_000, windowMs: 15 * MINUTE },
  /** Lesson progress and completion calls per contact (M5). */
  progress: { name: 'portal_progress', limit: 120, windowMs: MINUTE },
  /**
   * Reads per session (me, catalog, course, lesson, file: L2, M8). The limit of
   * the `RL_PORTAL` binding is fixed in the wrangler configs (120 / 60 s);
   * this one applies to the D1 fallback.
   */
  read: { name: 'portal_read', limit: 120, windowMs: MINUTE },
} as const satisfies Record<string, RateLimitRule>;

/** 32 random bytes, base64url (magic links and session tokens). */
const PORTAL_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const emailField = z.string().trim().max(320).pipe(z.email());
const turnstileField = z.string().max(2048).optional();
const passwordField = z.string().min(1).max(1024);

const portalLinkInputSchema = z.strictObject({
  email: emailField,
  turnstile: turnstileField,
});
const portalConsumeInputSchema = z.strictObject({
  token: z.string().regex(PORTAL_TOKEN_RE),
});
const portalPasswordInputSchema = z.strictObject({
  email: emailField,
  password: passwordField,
  turnstile: turnstileField,
});
const portalChangePasswordInputSchema = z.strictObject({
  password: passwordField,
  current: passwordField.optional(),
});
const portalLocaleInputSchema = z.strictObject({ locale: z.enum(LOCALES).nullable() });

/** Validates a JSON body of the portal: 422 `validation_failed` with the issues. */
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new GatewayError(
      422,
      'validation_failed',
      'invalid input',
      result.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    );
  }
  return result.data;
}

const rateLimited = () =>
  new GatewayError(429, 'rate_limited', 'too many requests, try again later');
const unauthenticated = () => new GatewayError(401, 'unauthorized', 'session_invalid');

/** A cookie value that cannot be one of our tokens is no session at all. */
function tokenOrNull(token: string | null | undefined): string | null {
  return token !== null && token !== undefined && PORTAL_TOKEN_RE.test(token) ? token : null;
}

async function hashOrNull(token: string | null | undefined): Promise<string | null> {
  const valid = tokenOrNull(token);
  return valid === null ? null : sha256Hex(valid);
}

async function consume(services: AuthServices, rule: RateLimitRule, key: string): Promise<boolean> {
  return (await services.limiter.consume(rule, key)).allowed;
}

/**
 * Audit of the portal (actor `system`). The target is the contact's address,
 * as the audit log shows people by email (D3); `details.contact_id` keeps the
 * id. Never fails the flow.
 */
async function auditPortal(
  ctx: GatewayContext,
  action: string,
  contactId: string | null,
  email: string | null,
  details: Record<string, string | number | boolean | null> = {},
): Promise<void> {
  await insertAudit(ctx.env.DB, {
    tenantId: ctx.tenant.id,
    actorUserId: null,
    actorType: 'system',
    action,
    target: email,
    details: { contact_id: contactId, ...details },
    ip: ctx.client.ip,
    now: Date.now(),
  }).catch((error: unknown) => console.error('[portal] audit failed', action, error));
}

function clientOf(ctx: GatewayContext) {
  return { ip: ctx.client.ip, user_agent: ctx.client.userAgent, country: ctx.client.country };
}

/**
 * Origin of the portal links, from the database (never from request headers):
 * the verified `portal` domain of the workspace; in local dev, without one,
 * the edge path `/_portal/<slug>`. Null: no link can be sent.
 */
export async function portalOrigin(
  env: Pick<Env, 'DB' | 'ENVIRONMENT' | 'EDGE_ORIGIN'>,
  tenant: { id: string; slug: string },
): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT hostname FROM domains WHERE tenant_id = ? AND kind = 'portal' AND status = 'verified'
     ORDER BY created_at LIMIT 1`,
  )
    .bind(tenant.id)
    .first<{ hostname: string }>();
  if (row !== null) return `https://${row.hostname}`;
  return env.ENVIRONMENT === 'dev'
    ? `${edgeOrigin(env)}/_portal/${encodeURIComponent(tenant.slug)}`
    : null;
}

// ------------------------------------------------------------- magic link

/**
 * `POST /portal/api/auth/link {email, turnstile?}`. Answers `{ok: true}` at
 * once whatever the address (unknown, without access, valid): only the IP
 * limit (429) and Turnstile (403, when the portal setting is on) can refuse,
 * and neither depends on the address. The lookup, the per-address limit, the
 * token and the email run in `waitUntil` (`portalLinkWork`).
 */
export async function requestPortalLink(
  ctx: GatewayContext,
  input: unknown,
): Promise<{ ok: true }> {
  const { email, turnstile } = parse(portalLinkInputSchema, input);
  const services = await getAuthServices(ctx.env);
  const ip = ctx.client.ip ?? 'unknown';
  if (!(await consume(services, PORTAL_RATE_RULES.linkIp, `${ctx.tenant.id}:${ip}`)))
    throw rateLimited();
  const settings = await ctx.crm('portal.settings.get', {});
  if (
    settings.turnstile &&
    services.turnstile.enabled &&
    !(await services.turnstile.verify(turnstile, ctx.client.ip))
  ) {
    throw new GatewayError(403, 'turnstile_required', 'bot verification failed');
  }
  ctx.executionCtx.waitUntil(
    portalLinkWork(ctx, normalizePortalEmail(email)).catch((error: unknown) =>
      console.error('[portal] link request failed', error),
    ),
  );
  return { ok: true };
}

/**
 * Background part of a link request: per-address limit (above it nothing
 * happens), lookup and token (`portal.link.issue`), audit, email. Exported for
 * tests and for a handler that schedules it differently.
 */
export async function portalLinkWork(
  ctx: GatewayContext,
  email: string,
): Promise<{ outcome: string; url?: string }> {
  const services = await getAuthServices(ctx.env);
  const key = `${ctx.tenant.id}:${await accountKey(email)}`;
  if (!(await consume(services, PORTAL_RATE_RULES.linkAccount, key)))
    return { outcome: 'rate_limited' };
  const origin = await portalOrigin(ctx.env, ctx.tenant);
  if (origin === null) {
    console.warn(`[portal] ${ctx.tenant.slug}: no verified portal domain, link not sent`);
    return { outcome: 'no_domain' };
  }
  const token = randomToken(32);
  const issued = await ctx.crm('portal.link.issue', { email, token_hash: await sha256Hex(token) });
  if (issued.outcome !== 'unknown' && issued.outcome !== 'disabled') {
    await auditPortal(ctx, 'portal.link_requested', issued.contact_id, email, {
      outcome: issued.outcome,
    });
  }
  if (issued.outcome !== 'issued') return { outcome: issued.outcome };
  const settings = await ctx.crm('portal.settings.get', {});
  const url = `${origin}/accesso#token=${token}`;
  const now = Date.now();
  await ctx.env.EMAIL_SEND.send(
    portalEmail({
      kind: 'link',
      id: `portal-link-${ulid()}`,
      tenantId: ctx.tenant.id,
      contactId: issued.contact_id,
      email: issued.email,
      locale: issued.locale,
      // L3: the portal name in the student's language, else the base title, else the workspace name.
      portalName: settings.translations[issued.locale]?.title ?? settings.title ?? ctx.tenant.name,
      firstName: issued.first_name,
      url,
      minutes: Math.round(PORTAL_LINK_TTL_MS / MINUTE),
      now,
      notAfter: issued.expires_at,
    }),
  );
  return { outcome: 'issued', url };
}

export interface PortalLogin extends PortalSessionStart {
  /** New session token for the `__Host-psid` cookie (never in a JSON body to the browser). */
  readonly session_token: string;
}

/** `POST /portal/api/auth/consume {token}`: single use, starts a session, ends the one in the cookie. */
export async function consumePortalLink(
  ctx: GatewayContext,
  input: unknown,
  currentSessionToken: string | null,
): Promise<PortalLogin> {
  const { token } = parse(portalConsumeInputSchema, input);
  const services = await getAuthServices(ctx.env);
  const ip = ctx.client.ip ?? 'unknown';
  if (!(await consume(services, PORTAL_RATE_RULES.loginIp, `${ctx.tenant.id}:${ip}`)))
    throw rateLimited();
  const sessionToken = randomToken(32);
  const started = await ctx.crm('portal.link.consume', {
    token_hash: await sha256Hex(token),
    session_token_hash: await sha256Hex(sessionToken),
    previous_session_hash: await hashOrNull(currentSessionToken),
    client: clientOf(ctx),
  });
  await auditPortal(ctx, 'portal.login', started.contact_id, started.email, {
    method: 'link',
    bound: started.bound,
  });
  return { ...started, session_token: sessionToken };
}

// --------------------------------------------------------------- password

/**
 * `POST /portal/api/auth/password {email, password, turnstile?}`. Unknown
 * address, contact without access and wrong password answer the same 401
 * `invalid_credentials` after the same Argon2id work (`verifyPasswordUniform`
 * hashes a dummy value when there is no stored hash).
 */
export async function portalPasswordLogin(
  ctx: GatewayContext,
  input: unknown,
  currentSessionToken: string | null,
): Promise<PortalLogin> {
  const body = parse(portalPasswordInputSchema, input);
  const email = normalizePortalEmail(body.email);
  const services = await getAuthServices(ctx.env);
  const ip = ctx.client.ip ?? 'unknown';
  const tenant = ctx.tenant.id;
  const key = await accountKey(email);
  const settings = await ctx.crm('portal.settings.get', {});
  if (!settings.password_login) {
    throw new GatewayError(
      403,
      'password_login_disabled',
      'password sign-in is off for this portal',
    );
  }
  if (!(await consume(services, PORTAL_RATE_RULES.loginIp, `${tenant}:${ip}`))) throw rateLimited();
  if (!(await consume(services, PORTAL_RATE_RULES.passwordAccount, `${tenant}:${key}`)))
    throw rateLimited();

  const turnstileOn = settings.turnstile && services.turnstile.enabled;
  const failures = Math.max(
    (await services.limiter.peek?.(PORTAL_RATE_RULES.loginFailures, `${tenant}:${key}`)) ?? 0,
    (await services.limiter.peek?.(PORTAL_RATE_RULES.loginFailures, `${tenant}:ip:${ip}`)) ?? 0,
  );
  if (
    turnstileOn &&
    failures >= AUTH_POLICY.turnstileAfterFailedLogins &&
    !(await services.turnstile.verify(body.turnstile, ctx.client.ip))
  ) {
    throw new GatewayError(403, 'turnstile_required', 'bot verification required');
  }

  const lookup = await ctx.crm('portal.password.lookup', { email });
  const valid = await verifyPasswordUniform(services, lookup.password_hash, body.password);
  const sessionToken = randomToken(32);
  const started =
    valid && lookup.allowed && lookup.contact_id !== null && lookup.password_hash !== null
      ? await ctx
          .crm('portal.password.login', {
            email,
            contact_id: lookup.contact_id,
            password_hash: lookup.password_hash,
            session_token_hash: await sha256Hex(sessionToken),
            previous_session_hash: await hashOrNull(currentSessionToken),
            client: clientOf(ctx),
          })
          // No access to any lesson (checked only after the password) or a hash changed since
          // the lookup: the same answer as a wrong password.
          .catch((error: unknown) => {
            if (error instanceof GatewayError && error.status === 401) return null;
            throw error;
          })
      : null;
  if (started === null) {
    await services.limiter.consume(PORTAL_RATE_RULES.loginFailures, `${tenant}:${key}`);
    await services.limiter.consume(PORTAL_RATE_RULES.loginFailures, `${tenant}:ip:${ip}`);
    const required = turnstileOn && failures + 1 >= AUTH_POLICY.turnstileAfterFailedLogins;
    throw new GatewayError(
      401,
      'invalid_credentials',
      'invalid email or password',
      required ? [{ path: 'turnstile', message: 'required' }] : undefined,
    );
  }
  await auditPortal(ctx, 'portal.login', started.contact_id, started.email, {
    method: 'password',
  });
  return { ...started, session_token: sessionToken };
}

// --------------------------------------------------------------- sessions

/**
 * Session check for every portal op (`portal.session.validate`): 401 without
 * a valid session, 403 when the portal is off or (with `access`, the default)
 * the contact sees no lesson any more.
 */
export async function portalSession(
  ctx: GatewayContext,
  sessionToken: string | null,
  options: { access?: boolean } = {},
): Promise<PortalSessionInfo> {
  const hash = await hashOrNull(sessionToken);
  if (hash === null) throw unauthenticated();
  return ctx.crm('portal.session.validate', { token_hash: hash, access: options.access ?? true });
}

/** `POST /portal/api/auth/logout`: ends the session of the cookie (none: nothing to do). */
export async function portalLogout(
  ctx: GatewayContext,
  sessionToken: string | null,
): Promise<{ ok: true }> {
  const hash = await hashOrNull(sessionToken);
  if (hash === null) return { ok: true };
  const { contact_id, email } = await ctx.crm('portal.session.logout', { token_hash: hash });
  if (contact_id !== null) await auditPortal(ctx, 'portal.logout', contact_id, email);
  return { ok: true };
}

/** `PATCH /portal/api/me {locale}`. */
export async function setPortalLocale(
  ctx: GatewayContext,
  input: unknown,
  sessionToken: string | null,
): Promise<{ locale: (typeof LOCALES)[number] | null }> {
  const { locale } = parse(portalLocaleInputSchema, input);
  const hash = await hashOrNull(sessionToken);
  if (hash === null) throw unauthenticated();
  return ctx.crm('portal.me.locale', { token_hash: hash, locale });
}

/**
 * `PUT /portal/api/me/password {password, current?}`. `current` is required
 * when a password exists, unless the session came from a magic link less
 * than 15 minutes ago. At most 5 calls an hour per contact go past that
 * check (429 before the breach lookup, the hashing and the email, with or
 * without `current`). Policy: 12-256 characters and not breached. Then the
 * session gets a new token (returned), every other session ends, the student
 * gets a `password_changed` email and the change is audited.
 */
export async function changePortalPassword(
  ctx: GatewayContext,
  input: unknown,
  sessionToken: string | null,
): Promise<{ session_token: string; expires_at: number; absolute_expires_at: number }> {
  const body = parse(portalChangePasswordInputSchema, input);
  const hash = await hashOrNull(sessionToken);
  if (hash === null) throw unauthenticated();
  const services = await getAuthServices(ctx.env);
  const state = await ctx.crm('portal.password.state', { token_hash: hash });
  if (!state.password_login) {
    throw new GatewayError(
      403,
      'password_login_disabled',
      'password sign-in is off for this portal',
    );
  }
  if (state.current_required) {
    if (body.current === undefined) {
      throw new GatewayError(403, 'current_password_required', 'enter your current password');
    }
    const key = `${ctx.tenant.id}:contact:${state.contact_id}`;
    if (!(await consume(services, PORTAL_RATE_RULES.passwordAccount, key))) throw rateLimited();
    if (!(await verifyPasswordUniform(services, state.password_hash, body.current))) {
      throw new GatewayError(
        403,
        'invalid_current_password',
        'the current password is not correct',
      );
    }
  }
  const setKey = `${ctx.tenant.id}:contact:${state.contact_id}`;
  if (!(await consume(services, PORTAL_RATE_RULES.passwordSet, setKey))) throw rateLimited();
  const policy = await checkPasswordPolicy(body.password, services.breachChecker);
  if (policy !== null) {
    throw new GatewayError(422, 'validation_failed', 'the password does not meet the policy', [
      { path: 'password', message: `password_${policy}` },
    ]);
  }
  const newToken = randomToken(32);
  const saved = await ctx.crm('portal.password.set', {
    token_hash: hash,
    expected_hash: state.password_hash,
    new_hash: await services.hasher.hash(body.password),
    new_session_token_hash: await sha256Hex(newToken),
  });
  await auditPortal(ctx, 'portal.password_set', saved.contact_id, saved.email, {
    changed: saved.had_password,
    revoked_sessions: saved.revoked_sessions,
  });
  const settings = await ctx.crm('portal.settings.get', {});
  const now = Date.now();
  ctx.executionCtx.waitUntil(
    ctx.env.EMAIL_SEND.send(
      portalEmail({
        kind: 'password_changed',
        id: `portal-password-${ulid()}`,
        tenantId: ctx.tenant.id,
        contactId: saved.contact_id,
        email: saved.email,
        locale: saved.locale,
        portalName: settings.translations[saved.locale]?.title ?? settings.title ?? ctx.tenant.name,
        firstName: saved.first_name,
        now,
        notAfter: null,
      }),
    ).catch((error: unknown) => console.error('[portal] password notice failed', error)),
  );
  return {
    session_token: newToken,
    expires_at: saved.expires_at,
    absolute_expires_at: saved.absolute_expires_at,
  };
}

/** A neutral 429 of the portal that says when to try again (`retry-after`, seconds). */
export class PortalRateLimited extends GatewayError {
  constructor(readonly retryAfterS: number) {
    super(429, 'rate_limited', 'too many requests, try again later');
  }
}

/**
 * Limit of the portal reads (L2, M8): 120 a minute per session, through the
 * Workers Rate Limiting binding `RL_PORTAL` (the D1 limiter without it). Keyed
 * on the hash of the cookie token, before the op: no extra call to validate
 * the session first.
 */
export async function enforcePortalReadRate(
  ctx: GatewayContext,
  sessionHash: string,
): Promise<void> {
  const services = await getAuthServices(ctx.env);
  const result = await services.portalLimiter.consume(
    PORTAL_RATE_RULES.read,
    `${ctx.tenant.id}:${sessionHash}`,
  );
  if (!result.allowed) {
    throw new PortalRateLimited(Math.max(1, Math.ceil(result.retryAfterMs / 1000)));
  }
}

/**
 * Limit of the lesson progress and completion calls (M5): 120 a minute per
 * contact, then a neutral 429.
 */
export async function enforcePortalProgressRate(
  ctx: GatewayContext,
  contactId: string,
): Promise<void> {
  const services = await getAuthServices(ctx.env);
  if (!(await consume(services, PORTAL_RATE_RULES.progress, `${ctx.tenant.id}:${contactId}`)))
    throw rateLimited();
}
