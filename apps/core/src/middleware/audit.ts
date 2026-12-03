import type { Context } from 'hono';
import { insertAudit, type AuditEntry } from '../auth/store';
import type { AppEnv } from './context';
import { clientIp } from './request';

export type AuditDetails = Record<string, string | number | boolean | null>;

type AuditOptions = {
  /** A stable event ID lets a retried operation recover the audit without a second event. */
  id?: string;
  target?: string | null;
  details?: AuditDetails | null;
  /** Overrides for flows without an authenticated context (login, reset…). */
  tenantId?: string | null;
  actorUserId?: string | null;
};

export function auditEntry(c: Context<AppEnv>, action: string, options: AuditOptions): AuditEntry {
  const auth = c.get('auth');
  const tenant = c.get('tenant');
  return {
    ...(options.id === undefined ? {} : { id: options.id }),
    tenantId: options.tenantId !== undefined ? options.tenantId : (tenant?.tenant.id ?? null),
    actorUserId: options.actorUserId !== undefined ? options.actorUserId : (auth?.user.id ?? null),
    actorType:
      auth?.kind === 'api_key' || auth?.kind === 'app'
        ? auth.kind
        : auth === undefined && options.actorUserId === undefined
          ? 'system'
          : 'user',
    ...(auth?.kind === 'app' ? { actorAppId: auth.app.appId } : {}),
    ...(auth?.kind === 'api_key' ? { actorKeyId: auth.apiKey.id } : {}),
    action,
    target: options.target ?? null,
    details: options.details ?? null,
    ip: clientIp(c),
    now: c.get('services').now(),
  };
}

/**
 * Appends an audit log entry. Tenant, actor and IP come from the verified
 * context. Never pass secrets, tokens, codes or full personal data in details.
 */
export async function audit(c: Context<AppEnv>, action: string, options: AuditOptions = {}) {
  await insertAudit(c.env.DB, auditEntry(c, action, options));
}
