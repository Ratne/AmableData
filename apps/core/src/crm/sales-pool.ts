import type {
  ClaimSalesPoolInput,
  ClaimSalesPoolResult,
  SalesPoolPage,
  SalesPoolQuery,
} from '@amable/api-types';
import type { CrmContext } from './context';
import * as calendar from './calendar';
import * as contacts from './contacts';
import * as deals from './deals';
import { CrmError, notFound } from './errors';
import { emit } from './events';
import { salesFirstTaskDueAt } from './sales-follow-up';
import { assertSalesEnabled } from './sales-groups';
import { decodeCursor, encodeCursor, toIso } from './util';

interface PoolRequestRow {
  id: string;
  source_type: 'manual' | 'form' | 'tag' | 'booking' | 'import' | 'api' | 'automation';
  contact_id: string;
  opportunity_id: string | null;
  group_id: string | null;
  state: 'waiting' | 'assigned' | 'cancelled';
  assigned_to: string | null;
  task_id: string | null;
  received_at: number;
  version: number;
  first_task_title: string | null;
  first_task_due_at: number | null;
}

interface OpportunityRow {
  id: string;
  title: string;
  owner_id: string | null;
  next_action: string | null;
  next_action_at: number | null;
}

interface OpenTaskRow {
  id: string;
  assigned_to: string | null;
}

function visibleGroupsClause(
  ctx: CrmContext,
  alias: string,
): { sql: string; params: (string | null)[] } {
  if (ctx.actor.role !== 'sales') return { sql: '1 = 1', params: [] };
  if (ctx.actor.id === null) return { sql: '1 = 0', params: [] };
  return {
    sql: `EXISTS (
      SELECT 1 FROM crm_sales_group_members member
       WHERE member.group_id = ${alias}.group_id AND member.user_id = ? AND member.active = 1
    )`,
    params: [ctx.actor.id],
  };
}

function activeQueueGroupClause(alias: string): string {
  return `EXISTS (
    SELECT 1 FROM crm_sales_groups queue_group
     WHERE queue_group.id = ${alias}.group_id AND queue_group.mode = 'queue'
       AND queue_group.enabled = 1 AND queue_group.deleted_at IS NULL
  )`;
}

function poolWhere(
  ctx: CrmContext,
  groupId: string | undefined,
): { sql: string; params: (string | number | null)[] } {
  const visible = visibleGroupsClause(ctx, 'request_row');
  return {
    sql: `request_row.state = 'waiting' AND request_row.group_id IS NOT NULL
      AND (${activeQueueGroupClause('request_row')})
      AND (${visible.sql})
      ${groupId === undefined ? '' : 'AND request_row.group_id = ?'}
      AND request_row.id = (
        SELECT candidate.id FROM crm_sales_assignment_requests candidate
         WHERE candidate.contact_id = request_row.contact_id AND candidate.state = 'waiting'
           AND candidate.group_id IS NOT NULL
           AND (${activeQueueGroupClause('candidate')})
           ${groupId === undefined ? '' : 'AND candidate.group_id = ?'}
           AND (${visibleGroupsClause(ctx, 'candidate').sql})
         ORDER BY candidate.received_at, candidate.id LIMIT 1
      )`,
    params: [
      ...visible.params,
      ...(groupId === undefined ? [] : [groupId]),
      ...(groupId === undefined ? [] : [groupId]),
      ...visibleGroupsClause(ctx, 'candidate').params,
    ],
  };
}

/** Lists anonymous waiting requests in the caller's enabled groups. */
export function listSalesPool(ctx: CrmContext, input: SalesPoolQuery): SalesPoolPage {
  assertSalesEnabled(ctx);
  const where = poolWhere(ctx, input.group_id);
  if (input.group_id !== undefined) assertCanSeeGroup(ctx, input.group_id);
  const total =
    ctx.db.all<{ total: number }>(
      `SELECT COUNT(*) AS total FROM crm_sales_assignment_requests request_row WHERE ${where.sql}`,
      ...where.params,
    )[0]?.total ?? 0;
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  if (cursor !== null && typeof cursor.v !== 'number') {
    throw new CrmError('bad_request', 'invalid sales queue cursor');
  }
  const rows =
    cursor === null
      ? ctx.db.all<PoolRequestRow>(
          `SELECT request_row.id, request_row.source_type, request_row.contact_id,
                  request_row.opportunity_id, request_row.group_id, request_row.state,
                  request_row.assigned_to, request_row.task_id, request_row.received_at,
                  request_row.version, request_row.first_task_title, request_row.first_task_due_at
             FROM crm_sales_assignment_requests request_row WHERE ${where.sql}
            ORDER BY request_row.received_at, request_row.id LIMIT ?`,
          ...where.params,
          input.limit + 1,
        )
      : ctx.db.all<PoolRequestRow>(
          `SELECT request_row.id, request_row.source_type, request_row.contact_id,
                  request_row.opportunity_id, request_row.group_id, request_row.state,
                  request_row.assigned_to, request_row.task_id, request_row.received_at,
                  request_row.version, request_row.first_task_title, request_row.first_task_due_at
             FROM crm_sales_assignment_requests request_row WHERE ${where.sql}
               AND (request_row.received_at > ? OR (request_row.received_at = ? AND request_row.id > ?))
            ORDER BY request_row.received_at, request_row.id LIMIT ?`,
          ...where.params,
          cursor.v,
          cursor.v,
          cursor.id,
          input.limit + 1,
        );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    data: page.map((row) => ({
      id: row.id,
      group_id: row.group_id,
      source_type: row.source_type,
      received_at: new Date(row.received_at).toISOString(),
      age_minutes: Math.max(0, Math.floor((ctx.now() - row.received_at) / 60_000)),
      version: row.version,
    })),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.received_at, id: last.id })
        : null,
    total,
  };
}

/** Claims every open opportunity for a contact with one atomic owner change. */
export function claimSalesPool(
  ctx: CrmContext,
  input: ClaimSalesPoolInput & { id: string },
): ClaimSalesPoolResult {
  assertSalesEnabled(ctx);
  const actorId = ctx.actor.id;
  if (actorId === null) throw new CrmError('forbidden', 'a signed-in seller is required');
  const request = getRequest(ctx, input.id);
  if (request.state === 'assigned') {
    if (request.assigned_to !== actorId) {
      throw new CrmError('conflict', 'this lead has already been claimed');
    }
    return claimedResult(request, actorId);
  }
  if (request.state !== 'waiting') throw notFound('sales queue ticket', input.id);
  if (request.version !== input.version) {
    throw new CrmError('conflict', 'this sales queue ticket changed; refresh the queue');
  }
  if (request.group_id === null) throw notFound('sales queue ticket', input.id);
  assertCanSeeGroup(ctx, request.group_id);

  const contact = contacts.getContactRow(ctx, request.contact_id);
  if (contact.owner_id !== null && contact.owner_id !== actorId) {
    throw new CrmError('conflict', 'this contact already has a different owner');
  }
  const opportunities = ctx.db.all<OpportunityRow>(
    `SELECT id, title, owner_id, next_action, next_action_at FROM crm_opportunities
      WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL ORDER BY created_at, id`,
    request.contact_id,
  );
  if (
    opportunities.some(
      (opportunity) => opportunity.owner_id !== null && opportunity.owner_id !== actorId,
    )
  ) {
    throw new CrmError('conflict', 'an open opportunity already has a different owner');
  }
  const selectedOpportunity = opportunities.find(({ id }) => id === request.opportunity_id);
  if (selectedOpportunity === undefined)
    throw notFound('opportunity', request.opportunity_id ?? '');

  if (contact.owner_id === null) {
    contacts.updateContact(ctx, { id: request.contact_id, data: { owner_id: actorId } });
    ctx.db.run(
      `UPDATE crm_sales_assignment_history SET ended_at = ?
        WHERE contact_id = ? AND ended_at IS NULL`,
      ctx.now(),
      request.contact_id,
    );
    ctx.db.run(
      `INSERT INTO crm_sales_assignment_history
         (id, contact_id, group_id, user_id, source_type, reason, started_at)
       VALUES (?, ?, ?, ?, ?, 'claimed from sales queue', ?)`,
      ctx.newId(),
      request.contact_id,
      request.group_id,
      actorId,
      request.source_type,
      ctx.now(),
    );
  }

  const tasksByOpportunity = new Map<string, string>();
  for (const opportunity of opportunities) {
    if (opportunity.owner_id !== actorId) {
      deals.updateOpportunity(ctx, { id: opportunity.id, data: { owner_id: actorId } });
    }
    const tasks = ctx.db.all<OpenTaskRow>(
      `SELECT id, assigned_to FROM crm_tasks
        WHERE opportunity_id = ? AND status = 'open' AND deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM crm_sales_booking_tasks booking WHERE booking.task_id = crm_tasks.id)
        ORDER BY due_at IS NULL, due_at, id`,
      opportunity.id,
    );
    let taskId = tasks[0]?.id;
    for (const task of tasks) {
      if (task.assigned_to !== actorId) {
        calendar.updateTask(ctx, { id: task.id, data: { assigned_to: actorId } });
      }
    }
    if (taskId === undefined) {
      const pending = ctx.db.all<{
        first_task_title: string | null;
        first_task_due_at: number | null;
      }>(
        `SELECT first_task_title, first_task_due_at FROM crm_sales_assignment_requests
          WHERE contact_id = ? AND opportunity_id = ? AND state = 'waiting'
          ORDER BY received_at, id LIMIT 1`,
        request.contact_id,
        opportunity.id,
      )[0];
      const dueAtMs =
        pending?.first_task_due_at ??
        opportunity.next_action_at ??
        Date.parse(salesFirstTaskDueAt(ctx));
      const task = calendar.createTask(ctx, {
        title: pending?.first_task_title ?? opportunity.next_action ?? 'Prima telefonata',
        type: 'call',
        priority: 'normal',
        assigned_to: actorId,
        contact_id: request.contact_id,
        opportunity_id: opportunity.id,
        due_at: Number.isFinite(dueAtMs) ? new Date(dueAtMs).toISOString() : null,
      });
      taskId = task.id;
      deals.updateOpportunity(ctx, {
        id: opportunity.id,
        data: {
          owner_id: actorId,
          next_action: pending?.first_task_title ?? opportunity.next_action ?? 'Prima telefonata',
          next_action_at: toIso(dueAtMs),
        },
      });
    }
    tasksByOpportunity.set(opportunity.id, taskId);
  }

  const openRequests = ctx.db.all<PoolRequestRow>(
    `SELECT id, source_type, contact_id, opportunity_id, group_id, state, assigned_to,
            task_id, received_at, version, first_task_title, first_task_due_at
       FROM crm_sales_assignment_requests WHERE contact_id = ? AND state = 'waiting'
      ORDER BY received_at, id`,
    request.contact_id,
  );
  for (const waiting of openRequests) {
    const taskId =
      waiting.opportunity_id === null
        ? null
        : (tasksByOpportunity.get(waiting.opportunity_id) ?? null);
    ctx.db.run(
      `UPDATE crm_sales_assignment_requests
          SET state = 'assigned', assigned_to = ?, assigned_at = ?, task_id = ?,
              version = version + 1, updated_at = ?
        WHERE id = ? AND state = 'waiting'`,
      actorId,
      ctx.now(),
      taskId,
      ctx.now(),
      waiting.id,
    );
  }
  const updated = getRequest(ctx, request.id);
  if (updated.state !== 'assigned' || updated.assigned_to !== actorId) {
    throw new CrmError('conflict', 'this lead has already been claimed');
  }
  emit(ctx, 'sales.queue.claimed', {
    contactId: request.contact_id,
    opportunityId: selectedOpportunity.id,
    assignedTo: actorId,
    assignmentRequestId: request.id,
  });
  return claimedResult(updated, actorId);
}

function claimedResult(row: PoolRequestRow, actorId: string): ClaimSalesPoolResult {
  if (row.opportunity_id === null || row.task_id === null) {
    throw new CrmError('conflict', 'the claimed lead has no active sales task');
  }
  return {
    assignment_request_id: row.id,
    contact_id: row.contact_id,
    opportunity_id: row.opportunity_id,
    task_id: row.task_id,
    assigned_to: actorId,
  };
}

function assertCanSeeGroup(ctx: CrmContext, groupId: string): void {
  const visible =
    ctx.db.all<{ present: number }>(
      `SELECT 1 AS present FROM crm_sales_groups group_row
      ${ctx.actor.role === 'sales' ? 'JOIN crm_sales_group_members member ON member.group_id = group_row.id' : ''}
     WHERE group_row.id = ? AND group_row.deleted_at IS NULL AND group_row.enabled = 1
       AND group_row.mode = 'queue'
       ${ctx.actor.role === 'sales' ? 'AND member.user_id = ? AND member.active = 1' : ''} LIMIT 1`,
      groupId,
      ...(ctx.actor.role === 'sales' ? [ctx.actor.id] : []),
    )[0] !== undefined;
  if (!visible) throw notFound('sales group', groupId);
}

function getRequest(ctx: CrmContext, id: string): PoolRequestRow {
  const row = ctx.db.all<PoolRequestRow>(
    `SELECT id, source_type, contact_id, opportunity_id, group_id, state, assigned_to,
            task_id, received_at, version, first_task_title, first_task_due_at
       FROM crm_sales_assignment_requests WHERE id = ?`,
    id,
  )[0];
  if (row === undefined) throw notFound('sales queue ticket', id);
  return row;
}
