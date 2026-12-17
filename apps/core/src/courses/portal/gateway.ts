import {
  EDGE_GATEWAY_DEV_SECRET,
  type GatewayTenantInfo,
  type GatewayTenantRef,
} from '@amable/api-types';
import { sha256Hex } from '@amable/auth';
import { acceptLanguageTags, LOCALES, type Locale } from '@amable/i18n/locale';
import {
  PORTAL_BASE_RE,
  PORTAL_CONFIG_OP,
  PORTAL_ID_RE,
  PORTAL_SESSION_EXPIRES_HEADER,
  PORTAL_SESSION_HEADER,
  PORTAL_TOKEN_RE,
  signVideoUrl,
  VIDEO_URL_NATIVE_TTL_S,
  VIDEO_URL_TTL_S,
  videoQuery,
  type PortalGatewayOps,
  type PortalLessonDetail,
  type PortalRawOp,
  type PortalVideo,
} from '@amable/portal';
import { z } from 'zod';
import { getAuthServices } from '../../auth/services';
import { findTenantBySlug } from '../../auth/store';
import type { Env } from '../../env';
import { fileHeaders } from '../../pages/media';
import {
  GatewayError,
  type GatewayContext,
  type GatewayHandlers,
  type GatewayRawHandlers,
} from '../../public/context';
import { rangedObject } from '../hls';
import {
  changePortalPassword,
  consumePortalLink,
  enforcePortalProgressRate,
  enforcePortalReadRate,
  parse,
  PortalRateLimited,
  portalLogout,
  portalPasswordLogin,
  requestPortalLink,
  setPortalLocale,
  type PortalLogin,
} from './auth';
import type { PortalVideoFacts } from './content';

/**
 * Gateway ops of the student portal (spec §5.3), merged into the public
 * gateway of the edge. They answer only on a verified `portal` hostname (a
 * `{ slug }` ref only in dev, for the `/_portal/<slug>` mirror), never through
 * the generic tenant resolution, and check the session in the core on every
 * call. The session token arrives in the signed input (`session`, the cookie
 * value) and leaves only in `PORTAL_SESSION_HEADER`: never in a JSON body.
 */

/** Tenant of a portal op: a verified portal hostname of the installation; a slug only in dev. */
export async function resolvePortalTenant(
  env: Env,
  ref: GatewayTenantRef,
): Promise<GatewayTenantInfo> {
  const row =
    'host' in ref
      ? await env.DB.prepare(
          `SELECT t.id AS id, t.slug AS slug, t.name AS name
           FROM domains d JOIN tenants t ON t.id = d.tenant_id
           WHERE d.hostname = ? AND d.kind = 'portal' AND d.status = 'verified'`,
        )
          .bind(ref.host.toLowerCase().replace(/:\d+$/, ''))
          .first<GatewayTenantInfo>()
      : env.ENVIRONMENT === 'dev'
        ? await findTenantBySlug(env.DB, ref.slug.toLowerCase())
        : null;
  if (row === null) throw new GatewayError(404, 'not_found', 'portal not found');
  return { id: row.id, slug: row.slug, name: row.name };
}

const rawInputSchema = z.strictObject({
  session: z.string().max(512).nullable(),
  id: z.string().regex(PORTAL_ID_RE).optional(),
  body: z.unknown().optional(),
  range: z.string().max(200).optional(),
  if_range: z.string().max(200).optional(),
  base: z.string().regex(PORTAL_BASE_RE).optional(),
  hls: z.literal('native').optional(),
});
type RawInput = z.infer<typeof rawInputSchema>;

function parseRaw(input: unknown): RawInput {
  const parsed = rawInputSchema.safeParse(input);
  if (!parsed.success) throw new GatewayError(400, 'bad_request', 'invalid input');
  return parsed.data;
}

function idOf(input: RawInput): string {
  if (input.id === undefined) throw new GatewayError(404, 'not_found', 'not found');
  return input.id;
}

/** SHA-256 of the cookie token; no well-formed token is no session (401). */
async function sessionHash(input: RawInput): Promise<string> {
  if (input.session === null || !PORTAL_TOKEN_RE.test(input.session)) {
    throw new GatewayError(401, 'unauthorized', 'session_invalid');
  }
  return sha256Hex(input.session);
}

/** Session of a read op (me, catalog, course, lesson, file): 120 a minute each (L2). */
async function readSession(ctx: GatewayContext, input: RawInput): Promise<string> {
  const hash = await sessionHash(input);
  await enforcePortalReadRate(ctx, hash);
  return hash;
}

/** Base of the URLs in the answers: the dev mirror only in dev, the portal host root otherwise. */
function urlBase(ctx: GatewayContext, input: RawInput): string {
  return ctx.env.ENVIRONMENT === 'dev' ? (input.base ?? '') : '';
}

/** Browser languages for the contents (bounded: they travel to the TenantDb). */
function acceptLanguage(ctx: GatewayContext): string[] {
  return acceptLanguageTags(ctx.client.acceptLanguage)
    .slice(0, 10)
    .map((tag) => tag.slice(0, 35));
}

function json(value: unknown, session?: { token: string; expiresAt: number }): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  };
  if (session !== undefined) {
    headers[PORTAL_SESSION_HEADER] = session.token;
    headers[PORTAL_SESSION_EXPIRES_HEADER] = String(session.expiresAt);
  }
  return new Response(JSON.stringify(value), { headers });
}

const signedIn = (login: PortalLogin) =>
  json(
    { ok: true, bound: login.bound },
    { token: login.session_token, expiresAt: login.absolute_expires_at },
  );

/** Secret of the video URLs: the gateway secret the edge shares (the dev constant in dev). */
function videoSecret(env: Env): string {
  const configured = env.EDGE_GATEWAY_SECRET;
  if (configured !== undefined && configured !== '') return configured;
  if (env.ENVIRONMENT === 'dev') return EDGE_GATEWAY_DEV_SECRET;
  throw new GatewayError(503, 'gateway_not_configured', 'EDGE_GATEWAY_SECRET missing');
}

/**
 * Signed URLs of a ready video (spec §4.7): bound to the tenant, the job and
 * this session; for a native HLS player (`native`, old iPhones) not bound to
 * the session and valid 1 hour (`v1n`).
 */
async function signedVideo(
  ctx: GatewayContext,
  facts: PortalVideoFacts | null,
  hash: string,
  base: string,
  native: boolean,
): Promise<PortalVideo | null> {
  if (facts === null || facts.status === 'processing') return facts;
  const exp = Math.floor(Date.now() / 1000) + (native ? VIDEO_URL_NATIVE_TTL_S : VIDEO_URL_TTL_S);
  const sig = await signVideoUrl(videoSecret(ctx.env), {
    tenantId: ctx.tenant.id,
    videoId: facts.id,
    jobId: facts.job_id,
    exp,
    sessionHash: native ? null : hash,
  });
  const query = videoQuery(facts.job_id, exp, sig, native);
  return {
    status: 'ready',
    id: facts.id,
    duration_s: facts.duration_s,
    width: facts.width,
    height: facts.height,
    master: `${base}/v/${facts.id}/master.m3u8?${query}`,
    poster: facts.poster === null ? null : `${base}/v/${facts.id}/${facts.poster}?${query}`,
    expires_at: exp,
  };
}

/** A file of the tenant's bucket, never outside its prefix. */
function tenantObject(ctx: GatewayContext, key: string): string {
  if (!key.startsWith(`tenants/${ctx.tenant.id}/`)) {
    throw new GatewayError(404, 'not_found', 'file not found');
  }
  return key;
}

/** Longest position or length a progress call may carry (videos stop at 6 hours). */
const PROGRESS_MAX_S = 86_400;

const progressBodySchema = z.strictObject({
  video_id: z.string().regex(PORTAL_ID_RE),
  position_s: z.number().min(0).max(PROGRESS_MAX_S),
  watched_delta_s: z.number().min(0).max(PROGRESS_MAX_S),
  duration_s: z.number().positive().max(PROGRESS_MAX_S),
  reason: z.enum(['tick', 'pause', 'ended', 'hidden']),
});
const completeBodySchema = z.strictObject({ completed: z.boolean() });

/**
 * Progress and completion calls: 120 a minute per contact (spec §5.4), checked
 * on the session's contact before the op writes anything (neutral 429).
 */
async function progressSession(ctx: GatewayContext, input: RawInput): Promise<string> {
  const hash = await sessionHash(input);
  const session = await ctx.crm('portal.session.validate', { token_hash: hash, access: false });
  await enforcePortalProgressRate(ctx, session.contact_id);
  return hash;
}

/** New outbox events (course.started, lesson_completed, completed): the automation engine runs them. */
function kickEngine(ctx: GatewayContext): void {
  ctx.executionCtx.waitUntil(
    ctx.env.ENGINE.get(ctx.env.ENGINE.idFromName(ctx.tenant.id))
      .kick(ctx.tenant.id)
      .catch((error: unknown) => console.error('[portal] engine kick failed', error)),
  );
}

type RawHandler = (ctx: GatewayContext, input: RawInput, request: Request) => Promise<Response>;

const raw: Record<PortalRawOp, RawHandler> = {
  async 'portal.auth.link'(ctx, input) {
    return json(await requestPortalLink(ctx, input.body ?? {}));
  },
  async 'portal.auth.consume'(ctx, input) {
    return signedIn(await consumePortalLink(ctx, input.body ?? {}, input.session));
  },
  async 'portal.auth.password'(ctx, input) {
    return signedIn(await portalPasswordLogin(ctx, input.body ?? {}, input.session));
  },
  async 'portal.auth.logout'(ctx, input) {
    return json(await portalLogout(ctx, input.session));
  },
  async 'portal.me.get'(ctx, input) {
    const hash = await readSession(ctx, input);
    return json(
      await ctx.crm('portal.me', { token_hash: hash, accept_language: acceptLanguage(ctx) }),
    );
  },
  async 'portal.me.locale'(ctx, input) {
    return json(await setPortalLocale(ctx, input.body ?? {}, input.session));
  },
  async 'portal.me.password'(ctx, input) {
    const changed = await changePortalPassword(ctx, input.body ?? {}, input.session);
    return json(
      { ok: true },
      { token: changed.session_token, expiresAt: changed.absolute_expires_at },
    );
  },
  async 'portal.catalog'(ctx, input) {
    const hash = await readSession(ctx, input);
    return json(
      await ctx.crm('portal.catalog', {
        token_hash: hash,
        accept_language: acceptLanguage(ctx),
        tenant_slug: ctx.tenant.slug,
        url_base: urlBase(ctx, input),
      }),
    );
  },
  async 'portal.course'(ctx, input) {
    const hash = await readSession(ctx, input);
    return json(
      await ctx.crm('portal.course', {
        token_hash: hash,
        accept_language: acceptLanguage(ctx),
        tenant_slug: ctx.tenant.slug,
        url_base: urlBase(ctx, input),
        course_id: idOf(input),
      }),
    );
  },
  async 'portal.lesson'(ctx, input) {
    const hash = await readSession(ctx, input);
    const lesson = await ctx.crm('portal.lesson', {
      token_hash: hash,
      accept_language: acceptLanguage(ctx),
      url_base: urlBase(ctx, input),
      lesson_id: idOf(input),
    });
    const detail: PortalLessonDetail = {
      ...lesson,
      video: await signedVideo(
        ctx,
        lesson.video,
        hash,
        urlBase(ctx, input),
        input.hls === 'native',
      ),
    };
    return json(detail);
  },
  async 'portal.file'(ctx, input) {
    const hash = await readSession(ctx, input);
    const file = await ctx.crm('portal.file', { token_hash: hash, file_id: idOf(input) });
    const response = await rangedObject(
      ctx.env.FILES,
      tenantObject(ctx, file.r2_key),
      file.size,
      input.range ?? null,
      { ...fileHeaders(file.content_type, file.filename), 'cache-control': 'private, no-store' },
      input.if_range ?? null,
    );
    return response;
  },
  async 'portal.lesson.progress'(ctx, input) {
    const body = parse(progressBodySchema, input.body ?? {});
    const hash = await progressSession(ctx, input);
    const { events, ...state } = await ctx.crm('portal.progress', {
      ...body,
      token_hash: hash,
      accept_language: acceptLanguage(ctx),
      lesson_id: idOf(input),
    });
    if (events) kickEngine(ctx);
    return json(state);
  },
  async 'portal.lesson.complete'(ctx, input) {
    const body = parse(completeBodySchema, input.body ?? {});
    const hash = await progressSession(ctx, input);
    const { events, ...state } = await ctx.crm('portal.complete', {
      token_hash: hash,
      lesson_id: idOf(input),
      completed: body.completed,
    });
    if (events) kickEngine(ctx);
    return json(state);
  },
  async 'portal.logo'(ctx) {
    const config = await ctx.crm('portal.config', { accept_language: [] });
    const object =
      !config.enabled || config.logo_key === null
        ? null
        : await ctx.env.FILES.get(tenantObject(ctx, config.logo_key));
    if (object === null) throw new GatewayError(404, 'not_found', 'no logo');
    return new Response(object.body, {
      headers: {
        ...fileHeaders(object.httpMetadata?.contentType ?? 'application/octet-stream', 'logo'),
        'cache-control': 'public, max-age=300',
      },
    });
  },
};

/** The neutral 429 of a limit, with `retry-after` (the edge passes it on). */
function limited(error: PortalRateLimited): Response {
  return new Response(JSON.stringify({ ok: false, error: error.toBody() }), {
    status: 429,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'retry-after': String(error.retryAfterS),
    },
  });
}

export const portalGatewayRawHandlers: GatewayRawHandlers = Object.fromEntries(
  Object.entries(raw).map(([op, handler]) => [
    op,
    (ctx: GatewayContext, input: unknown, request: Request) =>
      handler(ctx, parseRaw(input), request).catch((error: unknown) => {
        if (error instanceof PortalRateLimited) return limited(error);
        throw error;
      }),
  ]),
);

export const portalGatewayHandlers: GatewayHandlers = {
  async [PORTAL_CONFIG_OP](
    ctx: GatewayContext,
  ): Promise<PortalGatewayOps[typeof PORTAL_CONFIG_OP]['output']> {
    const config = await ctx.crm('portal.config', { accept_language: acceptLanguage(ctx) });
    if (!config.enabled) throw new GatewayError(404, 'not_found', 'portal not available');
    const services = await getAuthServices(ctx.env);
    // Per language: its own texts, else the base ones (the title, else the workspace name).
    const textsIn = (locale: Locale) => ({
      name: config.translations[locale]?.title ?? config.title ?? ctx.tenant.name,
      welcome: config.translations[locale]?.welcome ?? config.welcome,
    });
    const page = textsIn(config.locale);
    return {
      name: page.name,
      welcome: page.welcome,
      texts: Object.fromEntries(LOCALES.map((locale) => [locale, textsIn(locale)])),
      color: config.primary_color,
      logo: config.logo_key !== null,
      locale: config.locale,
      locales: LOCALES,
      password_login: config.password_login,
      turnstile_sitekey:
        config.turnstile && services.turnstile.enabled ? services.turnstileSiteKey : null,
    };
  },
};
