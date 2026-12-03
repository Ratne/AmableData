import { insertAudit, type AuditEntry } from '../auth/store';
import type { BookingOutcome } from '../booking/bookings';
import { recordBookingEffect, type BookingEffectInput } from '../booking/effects';
import { maskResponseForCache } from '../mcp/result';
import type { CrmContext } from './context';
import { first, type SqlDb } from './db/sql';
import { CrmError } from './errors';
import { idempotencyComplete } from './idempotency';

export const PENDING_WRITE_AUDIT_PREFIX = 'audit.pending:';
export const AUDIT_RETRY_MS = 60_000;

export interface IdempotencyClaim {
  key: string;
  requestHash: string;
}

export interface AuditedWrite {
  audit: AuditEntry & { id: string };
  claim?: IdempotencyClaim;
  status: 200 | 201;
  cacheMask?: readonly string[];
  bookingEffect?: BookingEffectInput;
}

export function assertWriteClaim(ctx: CrmContext, claim: IdempotencyClaim | undefined): void {
  if (claim === undefined) return;
  const active = first(
    ctx.db,
    'SELECT key FROM crm_idempotency_keys WHERE key = ? AND request_hash = ? AND status IS NULL',
    claim.key,
    claim.requestHash,
  );
  // A stale caller may resume after a concurrent request already completed its key.
  if (active === undefined) {
    throw new CrmError(
      'idempotency_in_progress',
      'Retry to read the completed receipt for this key',
    );
  }
}

export function commitWriteReceipt(ctx: CrmContext, write: AuditedWrite, result: unknown): void {
  const booking = write.bookingEffect === undefined ? undefined : (result as BookingOutcome);
  if (booking !== undefined && write.bookingEffect !== undefined) {
    recordBookingEffect(ctx, booking, write.bookingEffect);
  }
  const resource = booking?.booking ?? (result as { id: string });
  const audit = { ...write.audit, target: resource.id };
  if (write.claim !== undefined) {
    const body = maskResponseForCache(JSON.stringify(resource), write.cacheMask);
    idempotencyComplete(ctx, { key: write.claim.key, status: write.status, body });
  }
  ctx.db.run(
    'INSERT INTO tenant_meta (key, value) VALUES (?, ?)',
    PENDING_WRITE_AUDIT_PREFIX + audit.id,
    JSON.stringify(audit),
  );
}

export function acknowledgeWriteAudit(ctx: CrmContext, input: { id: string }): void {
  ctx.db.run('DELETE FROM tenant_meta WHERE key = ?', PENDING_WRITE_AUDIT_PREFIX + input.id);
}

export function hasPendingWriteAudit(db: SqlDb): boolean {
  return (
    first(
      db,
      'SELECT key FROM tenant_meta WHERE key GLOB ? LIMIT 1',
      PENDING_WRITE_AUDIT_PREFIX + '*',
    ) !== undefined
  );
}

export async function drainWriteAudits(db: SqlDb, auditDb: D1Database): Promise<void> {
  const batch = db.all<{ key: string; value: string }>(
    'SELECT key, value FROM tenant_meta WHERE key GLOB ? ORDER BY key LIMIT 25',
    PENDING_WRITE_AUDIT_PREFIX + '*',
  );
  for (const { key, value } of batch) {
    await insertAudit(auditDb, JSON.parse(value) as AuditEntry);
    db.run('DELETE FROM tenant_meta WHERE key = ?', key);
  }
}
