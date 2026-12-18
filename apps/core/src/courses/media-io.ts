import type { Context } from 'hono';
import { insertAudit } from '../auth/store';
import { callCrm, CrmHttpError } from '../crm/api/core';
import type { CrmActor } from '../crm/context';
import type { CrmOpInput, CrmOpName, CrmOpOutput, CrmResult } from '../crm/ops';
import type { Env } from '../env';
import { audit, getAuth, getTenant, type AppEnv } from '../middleware';
import type { AuditDetails } from '../middleware/audit';
import { dispatch } from './transcode/dispatch';

/**
 * What the end of a lesson upload needs (TenantDb ops, audit, transcoding
 * kick), from a request (`requestIo`) or from flows without a session: the
 * signed upload links and the background URL imports (`actorIo`). Every way
 * in (browser parts, signed links, URL import, inline body) then runs the same
 * completion code (`finishVideoUpload`, `finishFileUpload`).
 */
export interface MediaIo {
  readonly env: Env;
  readonly tenantId: string;
  crm<K extends CrmOpName>(op: K, input: CrmOpInput<K>): Promise<CrmOpOutput<K>>;
  audit(action: string, target: string, details?: AuditDetails): Promise<void>;
  /** Fills free transcoding slots without delaying the answer. */
  kick(): void;
}

/** Who started an upload or import: kept in its signed token or import job for the audit. */
export interface MediaActor {
  readonly type: 'user' | 'api_key' | 'app';
  readonly user: string;
  readonly key: string | null;
  readonly app: string | null;
}

export function mediaActorOf(c: Context<AppEnv>): MediaActor {
  const auth = getAuth(c);
  return {
    type: auth.kind === 'session' ? 'user' : auth.kind,
    user: auth.user.id,
    key: auth.apiKey?.id ?? null,
    app: auth.app?.appId ?? null,
  };
}

function kickWith(env: Env, defer: ((promise: Promise<unknown>) => void) | null): void {
  // No execution context (e.g. tests): the 5-minute cron starts the job.
  if (defer === null) return;
  defer(dispatch(env).catch((error: unknown) => console.error('[videos] dispatch failed', error)));
}

/** `waitUntil` of the request, null without an execution context. */
export function deferOf(c: Context<AppEnv>): ((promise: Promise<unknown>) => void) | null {
  let ctx: Context<AppEnv>['executionCtx'];
  try {
    ctx = c.executionCtx;
  } catch {
    return null;
  }
  return (promise) => ctx.waitUntil(promise);
}

export function requestIo(c: Context<AppEnv>): MediaIo {
  return {
    env: c.env,
    tenantId: getTenant(c).tenant.id,
    crm: (op, input) => callCrm(c, op, input),
    audit: (action, target, details) => audit(c, action, { target, details: details ?? null }),
    kick: () => kickWith(c.env, deferOf(c)),
  };
}

/** IO of a flow without a session, acting as the actor that started it (IP unknown). */
export function actorIo(
  env: Env,
  tenantId: string,
  actor: MediaActor,
  defer: ((promise: Promise<unknown>) => void) | null,
): MediaIo {
  const crmActor: CrmActor = { type: actor.type, id: actor.user, canReadSensitive: false };
  return {
    env,
    tenantId,
    crm: async (op, input) => {
      const stub = env.TENANT_DB.get(env.TENANT_DB.idFromName(tenantId));
      const result = (await stub.crm(op, crmActor, input)) as CrmResult<CrmOpOutput<typeof op>>;
      if (!result.ok) throw new CrmHttpError(result.error);
      return result.value;
    },
    audit: (action, target, details) =>
      insertAudit(env.DB, {
        tenantId,
        actorUserId: actor.user,
        actorType: actor.type,
        actorKeyId: actor.key,
        actorAppId: actor.app,
        action,
        target,
        details: details ?? null,
        ip: null,
        now: Date.now(),
      }),
    kick: () => kickWith(env, defer),
  };
}
