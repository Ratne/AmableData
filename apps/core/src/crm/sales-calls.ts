import type {
  CreateSalesCallIntentInput,
  RecordSalesCallInput,
  SalesCall,
  SalesCallIntent,
  SalesCallRecordResult,
} from '@amable/api-types';
import type { CrmContext } from './context';
import * as calendar from './calendar';
import * as contacts from './contacts';
import * as deals from './deals';
import { CrmError, invalid, notFound } from './errors';
import { emit } from './events';
import { assertSalesEnabled } from './sales-groups';
import * as sales from './sales';
import { getSalesRecordingForCall } from './sales-recordings';
import { suggestedSalesFollowUp } from './sales-follow-up';
import { decodeCursor, encodeCursor, parseIsoMs, toIso } from './util';

interface CallIntentRow {
  id: string;
  intent_key: string;
  contact_id: string;
  opportunity_id: string | null;
  task_id: string | null;
  seller_id: string;
  group_id: string | null;
  started_at: number;
  status: SalesCallIntent['status'];
  version: number;
  record_json: string | null;
}

interface CallRow {
  id: string;
  intent_id: string;
  contact_id: string;
  opportunity_id: string | null;
  task_id: string | null;
  seller_id: string;
  group_id: string | null;
  started_at: number;
  recorded_at: number;
  outcome: SalesCall['outcome'];
  duration_seconds: number | null;
  note: string | null;
  next_task_id: string | null;
}

interface OwnershipEpisode {
  user_id: string;
  group_id: string | null;
}

export function createSalesCallIntent(
  ctx: CrmContext,
  input: CreateSalesCallIntentInput,
): SalesCallIntent {
  assertSalesEnabled(ctx);
  const sellerId = requireActor(ctx);
  assertOwnedContact(ctx, input.contact_id, sellerId);
  const opportunityId = input.opportunity_id ?? null;
  const taskId = input.task_id ?? null;

  const existing = ctx.db.all<CallIntentRow>(
    `SELECT * FROM crm_sales_call_intents WHERE seller_id = ? AND intent_key = ?`,
    sellerId,
    input.intent_key,
  )[0];
  if (existing !== undefined) {
    if (
      existing.contact_id !== input.contact_id ||
      existing.opportunity_id !== opportunityId ||
      existing.task_id !== taskId
    ) {
      throw new CrmError('conflict', 'call intent key was reused for a different call');
    }
    return intentToApi(existing);
  }
  if (opportunityId !== null) assertOpenOpportunity(ctx, input.contact_id, opportunityId, sellerId);
  if (taskId !== null) assertOpenCallTask(ctx, input.contact_id, opportunityId, taskId, sellerId);

  const now = ctx.now();
  const episode = ownershipAt(ctx, input.contact_id, now);
  const id = ctx.newId();
  ctx.db.run(
    `INSERT INTO crm_sales_call_intents
       (id, intent_key, contact_id, opportunity_id, task_id, seller_id, group_id,
        started_at, status, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?)`,
    id,
    input.intent_key,
    input.contact_id,
    opportunityId,
    taskId,
    sellerId,
    episode?.group_id ?? null,
    now,
    now,
    now,
  );
  return intentToApi(getIntent(ctx, id));
}

export function cancelSalesCallIntent(
  ctx: CrmContext,
  input: { id: string; version: number },
): SalesCallIntent {
  assertSalesEnabled(ctx);
  const sellerId = requireActor(ctx);
  const intent = getIntent(ctx, input.id);
  if (intent.seller_id !== sellerId) throw notFound('call intent', input.id);
  if (intent.status === 'cancelled') return intentToApi(intent);
  if (intent.status !== 'open') throw new CrmError('conflict', 'the call outcome is already saved');
  if (intent.version !== input.version)
    throw new CrmError('conflict', 'call intent changed; reload it');
  assertOwnedContact(ctx, intent.contact_id, sellerId);
  ctx.db.run(
    `UPDATE crm_sales_call_intents SET status = 'cancelled', version = version + 1, updated_at = ?
      WHERE id = ? AND status = 'open' AND version = ?`,
    ctx.now(),
    input.id,
    input.version,
  );
  return intentToApi(getIntent(ctx, input.id));
}

export function recordSalesCall(
  ctx: CrmContext,
  input: RecordSalesCallInput & { id: string },
): SalesCallRecordResult {
  assertSalesEnabled(ctx);
  const sellerId = requireActor(ctx);
  const intent = getIntent(ctx, input.id);
  if (intent.seller_id !== sellerId) throw notFound('call intent', input.id);
  const normalized = normalizeRecordInput(input);
  if (intent.status === 'recorded') {
    if (intent.record_json !== normalized) {
      throw new CrmError('conflict', 'this call outcome was already saved with different details');
    }
    return replayCall(ctx, intent, sellerId);
  }
  if (intent.status !== 'open') throw new CrmError('conflict', 'the call intent was cancelled');
  if (intent.version !== input.version)
    throw new CrmError('conflict', 'call intent changed; reload it');

  assertOwnedContact(ctx, intent.contact_id, sellerId);
  const startedAt = parseIsoMs(input.started_at, 'started_at');
  if (startedAt > ctx.now()) throw invalid('started_at', 'call time cannot be in the future');
  const episode = ownershipAt(ctx, intent.contact_id, startedAt);
  const hasHistory =
    ctx.db.all<{ present: number }>(
      `SELECT 1 AS present FROM crm_sales_assignment_history WHERE contact_id = ? LIMIT 1`,
      intent.contact_id,
    )[0] !== undefined;
  if ((episode !== null && episode.user_id !== sellerId) || (episode === null && hasHistory)) {
    throw new CrmError('conflict', 'call time does not belong to your ownership period');
  }
  if (!['answered', 'callback'].includes(input.outcome) && input.duration_seconds != null) {
    throw invalid('duration_seconds', 'technical outcomes cannot have a talk duration');
  }
  if (
    input.duration_seconds != null &&
    (!Number.isInteger(input.duration_seconds) ||
      input.duration_seconds < 0 ||
      input.duration_seconds > 43_200)
  ) {
    throw invalid('duration_seconds', 'duration must be from 0 to 43200 seconds');
  }
  if (intent.opportunity_id !== null) {
    assertOpenOpportunity(ctx, intent.contact_id, intent.opportunity_id, sellerId);
  }
  if (intent.task_id !== null) {
    assertOpenCallTask(ctx, intent.contact_id, intent.opportunity_id, intent.task_id, sellerId);
  }

  const durationSeconds = input.duration_seconds ?? null;
  const note = input.note?.trim() || null;
  const now = ctx.now();
  let nextTaskId: string | null = null;
  if (intent.task_id !== null) {
    const task = ctx.db.all<{ type: string }>(
      `SELECT type FROM crm_tasks WHERE id = ? AND status = 'open' AND deleted_at IS NULL`,
      intent.task_id,
    )[0];
    if (task?.type === 'call') {
      if (ctx.actor.role === 'sales') calendar.completeSalesTask(ctx, { id: intent.task_id });
      else calendar.completeTask(ctx, { id: intent.task_id });
    }
  }
  const opportunityPipeline =
    intent.opportunity_id === null
      ? null
      : (ctx.db.all<{ pipeline_id: string }>(
          `SELECT pipeline_id FROM crm_opportunities WHERE id = ? AND deleted_at IS NULL`,
          intent.opportunity_id,
        )[0]?.pipeline_id ?? null);
  const nextTask =
    input.next_task === undefined && opportunityPipeline !== null
      ? suggestedSalesFollowUp(ctx, opportunityPipeline, input.outcome, now)
      : input.next_task;
  if (nextTask != null) {
    const dueAt = nextTask.due_at ?? null;
    const created = calendar.createTask(ctx, {
      title: nextTask.title.trim(),
      type: nextTask.type ?? 'call',
      priority: 'normal',
      assigned_to: sellerId,
      contact_id: intent.contact_id,
      opportunity_id: intent.opportunity_id,
      due_at: dueAt,
    });
    nextTaskId = created.id;
    if (intent.opportunity_id !== null) {
      deals.updateOpportunity(ctx, {
        id: intent.opportunity_id,
        data: {
          owner_id: sellerId,
          next_action: nextTask.title.trim(),
          next_action_at: dueAt,
        },
      });
    }
  }

  const id = ctx.newId();
  ctx.db.run(
    `INSERT INTO crm_sales_calls
       (id, intent_id, contact_id, opportunity_id, task_id, seller_id, group_id,
        started_at, recorded_at, outcome, duration_seconds, note, next_task_id, version, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    id,
    intent.id,
    intent.contact_id,
    intent.opportunity_id,
    intent.task_id,
    sellerId,
    episode?.group_id ?? intent.group_id,
    startedAt,
    now,
    input.outcome,
    durationSeconds,
    note,
    nextTaskId,
    now,
  );
  ctx.db.run(
    `UPDATE crm_sales_call_intents
        SET status = 'recorded', record_json = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND status = 'open' AND version = ?`,
    normalized,
    now,
    intent.id,
    input.version,
  );
  const saved = getCallByIntent(ctx, intent.id);
  emit(ctx, 'sales.call.recorded', {
    callId: id,
    contactId: intent.contact_id,
    opportunityId: intent.opportunity_id,
    taskId: intent.task_id,
    sellerId,
    outcome: input.outcome,
    durationSeconds,
  });
  return {
    call: callToApi(saved),
    completed_task_id: intent.task_id,
    next_task_id: nextTaskId,
    replayed: false,
  };
}

export function listSalesCalls(
  ctx: CrmContext,
  input: { contact_id: string; limit: number; cursor?: string },
): { data: SalesCall[]; next_cursor: string | null } {
  sales.getSalesContact(ctx, { id: input.contact_id });
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  if (cursor !== null && typeof cursor.v !== 'number') {
    throw new CrmError('bad_request', 'invalid sales call cursor');
  }
  const rows =
    cursor === null
      ? ctx.db.all<CallRow>(
          `SELECT * FROM crm_sales_calls WHERE contact_id = ?
            ORDER BY started_at DESC, id DESC LIMIT ?`,
          input.contact_id,
          input.limit + 1,
        )
      : ctx.db.all<CallRow>(
          `SELECT * FROM crm_sales_calls WHERE contact_id = ?
            AND (started_at < ? OR (started_at = ? AND id < ?))
            ORDER BY started_at DESC, id DESC LIMIT ?`,
          input.contact_id,
          cursor.v,
          cursor.v,
          cursor.id,
          input.limit + 1,
        );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    data: page.map((row) => ({
      ...callToApi(row),
      recording: getSalesRecordingForCall(ctx, row.id),
    })),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.started_at, id: last.id })
        : null,
  };
}

function replayCall(
  ctx: CrmContext,
  intent: CallIntentRow,
  sellerId: string,
): SalesCallRecordResult {
  assertOwnedContact(ctx, intent.contact_id, sellerId);
  const call = getCallByIntent(ctx, intent.id);
  return {
    call: callToApi(call),
    completed_task_id: call.task_id,
    next_task_id: call.next_task_id,
    replayed: true,
  };
}

function normalizeRecordInput(input: RecordSalesCallInput): string {
  const startedAt = parseIsoMs(input.started_at, 'started_at');
  return JSON.stringify({
    started_at: startedAt,
    outcome: input.outcome,
    duration_seconds: input.duration_seconds ?? null,
    note: input.note?.trim() || null,
    next_task:
      input.next_task == null
        ? null
        : {
            title: input.next_task.title.trim(),
            due_at:
              input.next_task.due_at == null
                ? null
                : parseIsoMs(input.next_task.due_at, 'next_task.due_at'),
            type: input.next_task.type ?? 'call',
          },
  });
}

function assertOwnedContact(ctx: CrmContext, contactId: string, sellerId: string) {
  const contact = sales.getSalesContact(ctx, { id: contactId });
  if (contact.owner_id !== sellerId) throw notFound('contact', contactId);
  return contact;
}

function assertOpenOpportunity(
  ctx: CrmContext,
  contactId: string,
  opportunityId: string,
  sellerId: string,
): void {
  const row = ctx.db.all<{ owner_id: string | null }>(
    `SELECT owner_id FROM crm_opportunities
      WHERE id = ? AND contact_id = ? AND status = 'open' AND deleted_at IS NULL`,
    opportunityId,
    contactId,
  )[0];
  if (row === undefined || row.owner_id !== sellerId) throw notFound('opportunity', opportunityId);
}

function assertOpenCallTask(
  ctx: CrmContext,
  contactId: string,
  opportunityId: string | null,
  taskId: string,
  sellerId: string,
): void {
  const row = ctx.db.all<{
    type: string;
    assigned_to: string | null;
    opportunity_id: string | null;
  }>(
    `SELECT type, assigned_to, opportunity_id FROM crm_tasks
      WHERE id = ? AND contact_id = ? AND status = 'open' AND deleted_at IS NULL`,
    taskId,
    contactId,
  )[0];
  if (
    row === undefined ||
    row.type !== 'call' ||
    row.assigned_to !== sellerId ||
    row.opportunity_id !== opportunityId
  ) {
    throw notFound('call task', taskId);
  }
}

function ownershipAt(
  ctx: CrmContext,
  contactId: string,
  startedAt: number,
): OwnershipEpisode | null {
  const row = ctx.db.all<OwnershipEpisode>(
    `SELECT user_id, group_id FROM crm_sales_assignment_history
      WHERE contact_id = ? AND started_at <= ? AND (ended_at IS NULL OR ended_at > ?)
      ORDER BY started_at DESC, id DESC LIMIT 1`,
    contactId,
    startedAt,
    startedAt,
  )[0];
  if (row !== undefined) return row;
  return null;
}

function requireActor(ctx: CrmContext): string {
  if (ctx.actor.id === null) throw new CrmError('forbidden', 'a signed-in seller is required');
  return ctx.actor.id;
}

function getIntent(ctx: CrmContext, id: string): CallIntentRow {
  const row = ctx.db.all<CallIntentRow>(`SELECT * FROM crm_sales_call_intents WHERE id = ?`, id)[0];
  if (row === undefined) throw notFound('call intent', id);
  return row;
}

function getCallByIntent(ctx: CrmContext, intentId: string): CallRow {
  const row = ctx.db.all<CallRow>(`SELECT * FROM crm_sales_calls WHERE intent_id = ?`, intentId)[0];
  if (row === undefined) throw new CrmError('conflict', 'saved call outcome is missing');
  return row;
}

function intentToApi(row: CallIntentRow): SalesCallIntent {
  return {
    id: row.id,
    contact_id: row.contact_id,
    opportunity_id: row.opportunity_id,
    task_id: row.task_id,
    started_at: new Date(row.started_at).toISOString(),
    status: row.status,
    version: row.version,
  };
}

function callToApi(row: CallRow): SalesCall {
  return {
    id: row.id,
    intent_id: row.intent_id,
    contact_id: row.contact_id,
    opportunity_id: row.opportunity_id,
    task_id: row.task_id,
    seller_id: row.seller_id,
    group_id: row.group_id,
    started_at: toIso(row.started_at) ?? '',
    recorded_at: toIso(row.recorded_at) ?? '',
    outcome: row.outcome,
    duration_seconds: row.duration_seconds,
    note: row.note,
    recording: null,
  };
}
