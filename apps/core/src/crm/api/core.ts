import { createRoute, OpenAPIHono, z, type RouteConfig } from '@hono/zod-openapi';
import { sha256Hex } from '@amable/auth';
import { errorResponseSchema } from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { Context, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ulid } from 'ulid';
import { insertAudit, type AuditEntry } from '../../auth/store';
import type { BookingOutcome } from '../../booking/bookings';
import type { BookingEffectInput } from '../../booking/effects';
import { maskCachedMcpResponse, mcpCacheMask } from '../../mcp/result';
import {
  getAuth,
  getTenant,
  handleError,
  requireAnyPermission,
  requirePermission,
  requireSession,
  requireStepUpForSession,
  requireStepUpForSessionWhen,
  tenantDb,
  type AppEnv,
} from '../../middleware';
import { auditEntry } from '../../middleware/audit';
import { afterCrmOp } from '../../public/public-cache';
import type { CrmActor } from '../context';
import { CrmError, type CrmErrorShape } from '../errors';
import type { CrmOpInput, CrmOpName, CrmOpOutput, CrmResult } from '../ops';
import type { AuditedWrite, IdempotencyClaim } from '../write-receipt';
import { isReadOnlyPreviewPost } from './read-only-post';

/** Error raised by the REST layer from a DO error result. */
export class CrmHttpError extends Error {
  constructor(readonly shape: CrmErrorShape) {
    super(shape.message);
  }
}

export function errorBody(
  shape: Pick<CrmErrorShape, 'code' | 'message' | 'details' | 'addresses'>,
) {
  return {
    error: shape.code,
    message: shape.message,
    ...(shape.details === undefined ? {} : { details: shape.details }),
    ...(shape.addresses === undefined ? {} : { addresses: shape.addresses }),
  };
}

/** Router factory: validation failures become 422 `validation_failed` with field details. */
export function createCrmRouter(): OpenAPIHono<AppEnv> {
  const router = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (result.success) return undefined;
      const details = result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.') || result.target,
        message: issue.message,
      }));
      return c.json(
        errorBody({
          code: 'validation_failed',
          message: `${details[0]?.path ?? result.target}: ${details[0]?.message ?? 'invalid'}`,
          details,
        }),
        422,
      );
    },
  });
  router.onError((error, c) => {
    if (error instanceof CrmHttpError) {
      return c.json(errorBody(error.shape), error.shape.status as ContentfulStatusCode);
    }
    if (error instanceof CrmError) {
      return c.json(errorBody(error.toShape()), error.status as ContentfulStatusCode);
    }
    return handleError(error, c);
  });
  return router;
}

const errorContent = { 'application/json': { schema: errorResponseSchema } };

/** Error responses every v2 route can return. */
const ERROR_RESPONSES = {
  401: { description: 'Missing or invalid session / API key', content: errorContent },
  403: { description: 'The caller lacks the required permission', content: errorContent },
  404: { description: 'Tenant or resource not found', content: errorContent },
  409: { description: 'Conflict (duplicate, idempotency key in progress)', content: errorContent },
  422: { description: 'Validation failed', content: errorContent },
} as const;

export const json = <T extends z.ZodType>(
  schema: T,
  description: string,
  example?: z.output<T>,
) => ({
  description,
  content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } },
});

export const jsonBody = <T extends z.ZodType>(schema: T, example?: z.input<T>) => ({
  required: true,
  content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } },
});

/**
 * Declares a v2 route: OpenAPI metadata, the standard error responses and the
 * permission it requires (enforced by `requirePermission` and published as
 * `x-amable-permission` in the OpenAPI document).
 */
export function crmRoute<const R extends Omit<RouteConfig, 'middleware' | 'security'>>(
  permission: Permission,
  config: R,
  options: {
    /** Always, or only when the predicate says the request touches secrets. */
    stepUp?: boolean | ((c: Context<AppEnv>) => boolean | Promise<boolean>);
    /** Also requires at least one of these (declared as `x-amable-permission-any`). */
    anyOf?: readonly Permission[];
    /** Restrict the endpoint to interactive user sessions; API keys and apps are denied. */
    sessionOnly?: boolean;
    /** Let the dedicated sales role through a contacts:read endpoint; the handler must scope contact IDs. */
    salesRead?: boolean;
    /** The handler uses a scoped domain key and rechecks authorization when replaying. */
    domainIdempotent?: boolean;
    /** Interactive controls are documented in REST but unavailable to agent clients. */
    mcp?: false;
  } = {},
) {
  const { stepUp, anyOf, sessionOnly, salesRead, domainIdempotent } = options;
  const permissionMiddleware: MiddlewareHandler<AppEnv> = salesRead
    ? async (c, next) => {
        const tenant = getTenant(c);
        if (tenant.role === 'sales' && tenant.can('sales:read')) return next();
        return requirePermission(permission)(c, next);
      }
    : requirePermission(permission);
  const middleware: MiddlewareHandler<AppEnv>[] = [permissionMiddleware];
  if (anyOf !== undefined) middleware.push(requireAnyPermission(anyOf));
  if (sessionOnly) middleware.push(requireSession());
  middleware.push(async (c, next) => {
    const tenant = getTenant(c);
    if (tenant.role === 'sales' && tenant.salesWorkspaceEnabled) {
      return requireSession()(c, next);
    }
    return next();
  });
  if (stepUp) {
    middleware.push(
      stepUp === true ? requireStepUpForSession() : requireStepUpForSessionWhen(stepUp),
    );
  }
  if (config.method === 'post' && !domainIdempotent) middleware.push(idempotency());
  const extra = {
    middleware: middleware.length === 1 ? middleware[0]! : middleware,
    security: [{ apiKey: [] }, { session: [] }] as Array<Record<string, string[]>>,
    'x-amable-permission': permission,
    ...(anyOf === undefined ? {} : { 'x-amable-permission-any': [...anyOf] }),
    ...(options.mcp === false ? { 'x-amable-mcp': false } : {}),
    ...(stepUp ? { 'x-amable-step-up': stepUp === true ? true : 'conditional' } : {}),
  };
  const route: R & typeof extra = Object.assign({}, config, extra, {
    responses: { ...ERROR_RESPONSES, ...config.responses },
  });
  return createRoute(route);
}

/** CRM actor of the verified caller. */
export function actorOf(c: Context<AppEnv>): CrmActor {
  const auth = getAuth(c);
  const tenant = getTenant(c);
  return {
    type: auth.kind === 'session' ? 'user' : auth.kind,
    id: auth.user.id,
    role: tenant.role,
    canReadSensitive: tenant.can('contacts:read_sensitive'),
    ...(c.get('suppressOutbound') === true ? { suppressOutbound: true } : {}),
  };
}

/** Runs a CRM operation in the verified tenant's DO; domain errors become HTTP errors. */
export async function callCrm<K extends CrmOpName>(
  c: Context<AppEnv>,
  op: K,
  input: CrmOpInput<K>,
): Promise<CrmOpOutput<K>> {
  const result = (await tenantDb(c).crm(op, actorOf(c), input)) as CrmResult<CrmOpOutput<K>>;
  if (!result.ok) throw new CrmHttpError(result.error);
  afterCrmOp(c, op, input, result.value);
  return result.value;
}

const idempotencyClaims = new WeakMap<Request, IdempotencyClaim>();

/** Staff mutations that commit their HTTP receipt and audit intent in the same tenant transaction. */
type AuditedOp =
  | 'esign.requests.create'
  | 'esign.requests.remind'
  | 'esign.requests.void'
  | 'booking.book'
  | 'booking.reschedule'
  | 'booking.cancel';

export async function callAuditedCrm<K extends AuditedOp>(
  c: Context<AppEnv>,
  op: K,
  input: CrmOpInput<K>,
  options: Pick<AuditedWrite, 'status'> & {
    action: string;
    details?: AuditEntry['details'];
    bookingEffect?: BookingEffectInput;
  },
): Promise<CrmOpOutput<K>> {
  const entry = auditEntry(c, options.action, { details: options.details ?? null });
  const audit = { ...entry, id: ulid(entry.now) };
  const raw = c.req.raw;
  const claim = idempotencyClaims.get(raw);
  const cacheMask = mcpCacheMask(raw);
  const write: AuditedWrite = {
    audit,
    status: options.status,
    ...(options.bookingEffect === undefined ? {} : { bookingEffect: options.bookingEffect }),
    ...(claim === undefined ? {} : { claim }),
    ...(cacheMask === undefined ? {} : { cacheMask }),
  };
  const result = (await tenantDb(c).crm(
    op,
    { ...actorOf(c), auditedWrite: write },
    input,
  )) as CrmResult<CrmOpOutput<K>>;
  if (!result.ok) {
    if (result.error.code === 'idempotency_in_progress') idempotencyClaims.delete(raw);
    throw new CrmHttpError(result.error);
  }
  idempotencyClaims.delete(raw);
  try {
    const target =
      options.bookingEffect === undefined
        ? (result.value as { id: string }).id
        : (result.value as BookingOutcome).booking.id;
    await insertAudit(c.env.DB, { ...audit, target });
    await callCrm(c, 'idempotency.ackAudit', { id: audit.id });
  } catch {
    // The tenant alarm retries the committed audit with the same event ID.
  }
  return result.value;
}

// ------------------------------------------------------------- idempotency

const SEALED_IDEMPOTENCY_BODY = 'sealed-idempotency:';
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,255}$/;
/** Responses worth replaying: success and deterministic client errors. */
const NON_REPLAYABLE = new Set([401, 403, 429]);
const transientOutcomes = new WeakSet<Request>();

/** Leave a transient response retryable when the operation owns a durable receipt. */
export function doNotReplayIdempotentResponse(request: Request): void {
  transientOutcomes.add(request);
}

/**
 * `Idempotency-Key` support for POSTs that opt into generic HTTP idempotency: the first request runs and its
 * response is stored for 24 h in the tenant DO; a retry with the same key and
 * body replays it (`Idempotent-Replayed: true`); the same key with a different
 * body is a 422, a concurrent duplicate a 409.
 */
export function idempotency(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header('idempotency-key');
    if (
      c.req.method !== 'POST' ||
      header === undefined ||
      isReadOnlyPreviewPost(c.req.method, c.req.path)
    )
      return next();
    if (!IDEMPOTENCY_KEY_RE.test(header)) {
      return c.json(
        errorBody({ code: 'bad_request', message: 'invalid Idempotency-Key header' }),
        400,
      );
    }
    const auth = getAuth(c);
    const key = `${auth.kind === 'api_key' ? `k:${auth.apiKey.id}` : auth.kind === 'app' ? `a:${auth.app.installId}` : `u:${auth.user.id}`}:${header}`;
    const body = await c.req.raw.clone().text();
    const requestHash = await sha256Hex(`${c.req.method} ${new URL(c.req.url).pathname}\n${body}`);
    const begin = await callCrm(c, 'idempotency.begin', { key, requestHash });
    const ad = `idempotency:${getTenant(c).tenant.id}:${key}:${requestHash}`;
    const box = c.get('services').secretBox;
    const encryption = c.get('idempotentResponseEncryption');
    if (begin.state === 'replay') {
      const replay =
        encryption !== undefined && begin.body.startsWith(SEALED_IDEMPOTENCY_BODY)
          ? await box.decrypt(begin.body.slice(SEALED_IDEMPOTENCY_BODY.length), ad)
          : begin.body;
      return new Response(replay, {
        status: begin.status,
        headers: { 'content-type': 'application/json', 'idempotent-replayed': 'true' },
      });
    }
    if (begin.state === 'mismatch') {
      return c.json(
        errorBody({
          code: 'idempotency_conflict',
          message: 'Idempotency-Key reused with a different request',
        }),
        422,
      );
    }
    if (begin.state === 'in_progress') {
      return c.json(
        errorBody({
          code: 'idempotency_in_progress',
          message: 'a request with this key is in progress',
        }),
        409,
      );
    }
    idempotencyClaims.set(c.req.raw, { key, requestHash });
    await next();
    if (!idempotencyClaims.delete(c.req.raw)) return;
    // The operation may still finish through the handler that owns its durable claim.
    // Keep the reservation and request hash until that handler settles or the lock expires.
    if (transientOutcomes.delete(c.req.raw)) return;
    const status = c.res.status;
    if (status >= 500 || NON_REPLAYABLE.has(status)) {
      await callCrm(c, 'idempotency.abort', { key });
    } else {
      const response = await c.res.clone().text();
      const body =
        encryption === 'read_write' && c.res.ok
          ? SEALED_IDEMPOTENCY_BODY + (await box.encrypt(response, ad))
          : maskCachedMcpResponse(c.req.raw, response);
      await callCrm(c, 'idempotency.complete', { key, status, body });
    }
  };
}
