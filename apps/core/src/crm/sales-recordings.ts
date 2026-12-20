import type {
  BeginSalesRecordingInput,
  BeginSalesRecordingResult,
  SalesRecording,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { CrmError, invalid, notFound } from './errors';
import { assertSalesEnabled, getSalesSettings } from './sales-groups';
import * as sales from './sales';
import { toIso } from './util';

const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
const PENDING_MAX_AGE_MS = 60 * 60_000;
const ARCHIVE_RETENTION_MS = 30 * 24 * 60 * 60_000;

interface RecordingRow {
  id: string;
  call_id: string;
  contact_id: string;
  seller_id: string;
  object_key: string;
  content_type: SalesRecording['content_type'];
  size_bytes: number;
  sha256: string | null;
  state: 'pending' | 'ready' | 'archived';
  upload_attempt_key: string | null;
  expires_at: number;
  archived_at: number | null;
  purged_at: number | null;
  created_at: number;
  updated_at: number;
}

type UploadStart = BeginSalesRecordingResult & { object_key: string | null };

function recordingToApi(row: RecordingRow): SalesRecording {
  if (row.sha256 === null) throw new CrmError('conflict', 'recording upload is incomplete');
  return {
    id: row.id,
    call_id: row.call_id,
    content_type: row.content_type,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    expires_at: toIso(row.expires_at) ?? '',
    archived_at: toIso(row.archived_at),
  };
}

function rowById(ctx: CrmContext, id: string): RecordingRow {
  const row = ctx.db.all<RecordingRow>(
    `SELECT * FROM crm_sales_recordings WHERE id = ? AND purged_at IS NULL`,
    id,
  )[0];
  if (row === undefined) throw notFound('sales recording', id);
  return row;
}

function rowByCall(ctx: CrmContext, callId: string): RecordingRow | undefined {
  return ctx.db.all<RecordingRow>(
    `SELECT * FROM crm_sales_recordings WHERE call_id = ? AND purged_at IS NULL`,
    callId,
  )[0];
}

function assertCanRead(ctx: CrmContext, row: RecordingRow): void {
  sales.getSalesContact(ctx, { id: row.contact_id });
}

function assertCanUpload(ctx: CrmContext, row: RecordingRow): void {
  assertCanRead(ctx, row);
}

export function beginSalesRecording(
  ctx: CrmContext,
  input: BeginSalesRecordingInput & { call_id: string; attempt_key: string },
): UploadStart {
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(input.attempt_key)) {
    throw invalid('attempt_key', 'invalid recording upload attempt key');
  }
  assertSalesEnabled(ctx);
  if (input.size_bytes < 1 || input.size_bytes > MAX_RECORDING_BYTES) {
    throw invalid('size_bytes', 'recording must be between 1 byte and 25 MiB');
  }
  const settings = getSalesSettings(ctx);
  if (!settings.recordings_enabled || settings.recordings_policy_reference === null) {
    throw new CrmError(
      'forbidden',
      'recording uploads are disabled until the workspace policy is configured',
    );
  }
  const call = ctx.db.all<{ id: string; contact_id: string; seller_id: string }>(
    `SELECT id, contact_id, seller_id FROM crm_sales_calls WHERE id = ?`,
    input.call_id,
  )[0];
  if (call === undefined) throw notFound('sales call', input.call_id);
  const now = ctx.now();
  sales.getSalesContact(ctx, { id: call.contact_id });
  const existing = ctx.db.all<RecordingRow>(
    `SELECT * FROM crm_sales_recordings WHERE call_id = ?`,
    input.call_id,
  )[0];
  if (existing !== undefined) {
    const expiredPending =
      existing.state === 'pending' &&
      (existing.purged_at !== null || existing.created_at <= now - PENDING_MAX_AGE_MS);
    if (existing.purged_at === null) assertCanUpload(ctx, existing);
    if (expiredPending) {
      const expiresAt = now + settings.recordings_retention_days * 24 * 60 * 60_000;
      const objectKey = `sales-recordings/${ctx.newId()}`;
      ctx.db.run(
        `UPDATE crm_sales_recordings SET contact_id = ?, seller_id = ?, content_type = ?,
            object_key = ?, upload_attempt_key = ?, size_bytes = ?, sha256 = NULL,
            state = 'pending', expires_at = ?, archived_at = NULL, purged_at = NULL,
            created_at = ?, updated_at = ? WHERE id = ? AND state = 'pending'`,
        call.contact_id,
        call.seller_id,
        input.content_type,
        objectKey,
        input.attempt_key,
        input.size_bytes,
        expiresAt,
        now,
        now,
        existing.id,
      );
      const retry = rowById(ctx, existing.id);
      return {
        recording: null,
        recording_id: retry.id,
        object_key: retry.object_key,
        replayed: false,
      };
    }
    if (existing.state === 'archived')
      throw new CrmError('conflict', 'restore the archived recording before replacing it');
    if (existing.content_type !== input.content_type || existing.size_bytes !== input.size_bytes) {
      throw new CrmError(
        'conflict',
        'a recording with different file details already exists for this call',
      );
    }
    if (existing.state === 'pending') {
      if (existing.upload_attempt_key === input.attempt_key) {
        return {
          recording: null,
          recording_id: existing.id,
          object_key: existing.object_key,
          replayed: true,
        };
      }
      if (existing.upload_attempt_key !== null) {
        throw new CrmError('conflict', 'another recording upload is already in progress');
      }
      const objectKey = `sales-recordings/${ctx.newId()}`;
      ctx.db.run(
        `UPDATE crm_sales_recordings SET object_key = ?, upload_attempt_key = ?, updated_at = ?
          WHERE id = ? AND state = 'pending' AND upload_attempt_key IS NULL`,
        objectKey,
        input.attempt_key,
        now,
        existing.id,
      );
      const claimed = rowById(ctx, existing.id);
      if (claimed.upload_attempt_key !== input.attempt_key) {
        throw new CrmError('conflict', 'recording upload changed while being claimed');
      }
      return {
        recording: null,
        recording_id: claimed.id,
        object_key: claimed.object_key,
        replayed: false,
      };
    }
    return {
      recording: recordingToApi(existing),
      recording_id: existing.id,
      object_key: null,
      replayed: true,
    };
  }
  const id = ctx.newId();
  const objectKey = `sales-recordings/${ctx.newId()}`;
  const expiresAt = now + settings.recordings_retention_days * 24 * 60 * 60_000;
  ctx.db.run(
    `INSERT INTO crm_sales_recordings
       (id, call_id, contact_id, seller_id, object_key, content_type, size_bytes, sha256,
        state, expires_at, archived_at, purged_at, created_at, updated_at, upload_attempt_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, NULL, NULL, ?, ?, ?)`,
    id,
    call.id,
    call.contact_id,
    call.seller_id,
    objectKey,
    input.content_type,
    input.size_bytes,
    expiresAt,
    now,
    now,
    input.attempt_key,
  );
  return { recording: null, recording_id: id, object_key: objectKey, replayed: false };
}

export function completeSalesRecording(
  ctx: CrmContext,
  input: { id: string; sha256: string; attempt_key: string },
): SalesRecording {
  const row = rowById(ctx, input.id);
  assertCanUpload(ctx, row);
  if (!/^[a-f0-9]{64}$/.test(input.sha256)) throw invalid('sha256', 'invalid SHA-256 digest');
  if (row.state === 'ready') {
    if (row.upload_attempt_key !== input.attempt_key || row.sha256 !== input.sha256)
      throw new CrmError('conflict', 'recording retry has different content');
    return recordingToApi(row);
  }
  if (
    row.state !== 'pending' ||
    row.expires_at <= ctx.now() ||
    row.upload_attempt_key !== input.attempt_key
  ) {
    throw new CrmError('conflict', 'recording upload expired or cannot be completed');
  }
  const now = ctx.now();
  ctx.db.run(
    `UPDATE crm_sales_recordings SET state = 'ready', sha256 = ?, updated_at = ?
      WHERE id = ? AND state = 'pending' AND upload_attempt_key = ? AND purged_at IS NULL`,
    input.sha256,
    now,
    input.id,
    input.attempt_key,
  );
  const saved = rowById(ctx, input.id);
  if (saved.state !== 'ready' || saved.sha256 !== input.sha256) {
    throw new CrmError('conflict', 'recording changed during upload');
  }
  return recordingToApi(saved);
}

/** Releases a failed in-flight attempt and rotates its key before another upload starts. */
export function failSalesRecording(
  ctx: CrmContext,
  input: { id: string; attempt_key: string },
): { cleanup: boolean; object_key: string | null } {
  const row = rowById(ctx, input.id);
  assertCanUpload(ctx, row);
  if (row.state !== 'pending' || row.upload_attempt_key !== input.attempt_key) {
    return { cleanup: false, object_key: null };
  }
  ctx.db.run(
    `UPDATE crm_sales_recordings SET object_key = ?, upload_attempt_key = NULL, updated_at = ?
      WHERE id = ? AND state = 'pending' AND upload_attempt_key = ?`,
    `sales-recordings/${ctx.newId()}`,
    ctx.now(),
    input.id,
    input.attempt_key,
  );
  return { cleanup: true, object_key: row.object_key };
}

export function getSalesRecording(
  ctx: CrmContext,
  input: { id: string },
): {
  recording: SalesRecording;
  object_key: string;
} {
  const row = rowById(ctx, input.id);
  assertCanRead(ctx, row);
  if (row.state !== 'ready' || row.expires_at <= ctx.now())
    throw notFound('sales recording', input.id);
  return { recording: recordingToApi(row), object_key: row.object_key };
}

export function getSalesRecordingForCall(ctx: CrmContext, callId: string): SalesRecording | null {
  const row = rowByCall(ctx, callId);
  if (
    row === undefined ||
    (row.state !== 'ready' && row.state !== 'archived') ||
    row.expires_at <= ctx.now() ||
    (row.state === 'archived' &&
      row.archived_at !== null &&
      row.archived_at + ARCHIVE_RETENTION_MS <= ctx.now())
  )
    return null;
  return recordingToApi(row);
}

export function archiveSalesRecording(ctx: CrmContext, input: { id: string }): SalesRecording {
  const row = rowById(ctx, input.id);
  assertCanUpload(ctx, row);
  if (row.state === 'archived') return recordingToApi(row);
  if (row.state !== 'ready')
    throw new CrmError('conflict', 'only a ready recording can be archived');
  ctx.db.run(
    `UPDATE crm_sales_recordings SET state = 'archived', archived_at = ?, updated_at = ? WHERE id = ?`,
    ctx.now(),
    ctx.now(),
    input.id,
  );
  return recordingToApi(rowById(ctx, input.id));
}

export function restoreSalesRecording(ctx: CrmContext, input: { id: string }): SalesRecording {
  const row = rowById(ctx, input.id);
  assertCanUpload(ctx, row);
  if (row.state === 'ready') return recordingToApi(row);
  if (
    row.state !== 'archived' ||
    row.expires_at <= ctx.now() ||
    (row.archived_at !== null && row.archived_at + ARCHIVE_RETENTION_MS <= ctx.now())
  ) {
    throw new CrmError('conflict', 'the recording can no longer be restored');
  }
  ctx.db.run(
    `UPDATE crm_sales_recordings SET state = 'ready', archived_at = NULL, updated_at = ? WHERE id = ?`,
    ctx.now(),
    input.id,
  );
  return recordingToApi(rowById(ctx, input.id));
}

export function expiredSalesRecordings(
  ctx: CrmContext,
  input: { now?: number; limit?: number } = {},
) {
  const now = input.now ?? ctx.now();
  const rows = ctx.db.all<{ id: string; object_key: string }>(
    `SELECT id, object_key FROM crm_sales_recordings
      WHERE purged_at IS NULL AND (
        (state = 'pending' AND created_at <= ?) OR
        (state = 'ready' AND expires_at <= ?) OR
        (state = 'archived' AND (expires_at <= ? OR archived_at <= ?))
      )
      ORDER BY created_at, id LIMIT ?`,
    now - PENDING_MAX_AGE_MS,
    now,
    now,
    now - ARCHIVE_RETENTION_MS,
    Math.min(100, Math.max(1, input.limit ?? 100)),
  );
  return rows;
}

export function markSalesRecordingsPurged(
  ctx: CrmContext,
  input: { ids: string[]; now?: number },
): number {
  const ids = [...new Set(input.ids)].slice(0, 98);
  if (ids.length === 0) return 0;
  const now = input.now ?? ctx.now();
  const placeholders = ids.map(() => '?').join(', ');
  ctx.db.run(
    `UPDATE crm_sales_recordings SET purged_at = ?, updated_at = ?
      WHERE purged_at IS NULL AND id IN (${placeholders})`,
    now,
    now,
    ...ids,
  );
  return (
    ctx.db.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM crm_sales_recordings WHERE purged_at = ? AND id IN (${placeholders})`,
      now,
      ...ids,
    )[0]?.n ?? 0
  );
}

export function salesRecordingKeysForContact(ctx: CrmContext, input: { contact_id: string }) {
  return ctx.db.all<{ id: string; object_key: string }>(
    `SELECT id, object_key FROM crm_sales_recordings WHERE contact_id = ? AND purged_at IS NULL`,
    input.contact_id,
  );
}

export function purgeSalesRecordingsForContact(ctx: CrmContext, input: { contact_id: string }) {
  const count =
    ctx.db.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM crm_sales_recordings WHERE contact_id = ? AND purged_at IS NULL`,
      input.contact_id,
    )[0]?.n ?? 0;
  ctx.db.run(
    `UPDATE crm_sales_recordings SET purged_at = ?, updated_at = ?
      WHERE contact_id = ? AND purged_at IS NULL`,
    ctx.now(),
    ctx.now(),
    input.contact_id,
  );
  return count;
}

export function nextSalesRecordingDue(ctx: Pick<CrmContext, 'db'>): number | null {
  return (
    ctx.db.all<{ due: number | null }>(
      `SELECT MIN(CASE
        WHEN state = 'pending' THEN created_at + ?
        WHEN state = 'ready' THEN expires_at
        WHEN state = 'archived' THEN MIN(expires_at, archived_at + ?)
      END) AS due
      FROM crm_sales_recordings WHERE purged_at IS NULL`,
      PENDING_MAX_AGE_MS,
      ARCHIVE_RETENTION_MS,
    )[0]?.due ?? null
  );
}
