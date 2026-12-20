import type {
  TransferSalesBatchInput,
  TransferSalesBatchResult,
  TransferSalesContactInput,
  TransferSalesContactResult,
} from '@amable/api-types';
import type { CrmContext } from './context';
import * as calendar from './calendar';
import * as contacts from './contacts';
import * as deals from './deals';
import { CrmError, notFound } from './errors';
import { emit } from './events';
import {
  assertSalesEnabled,
  isSalesGroupManager,
  salesContactAssignmentGroupId,
} from './sales-groups';

interface TransferRow extends TransferSalesContactResult {
  transfer_key: string;
  reason: string;
  group_id: string;
}

export function transferSalesContact(
  ctx: CrmContext,
  input: TransferSalesContactInput,
): TransferSalesContactResult {
  assertSalesEnabled(ctx);
  if (ctx.actor.id === null) throw new CrmError('forbidden', 'a signed-in user is required');
  const isWorkspaceAdmin = ctx.actor.role === 'owner' || ctx.actor.role === 'admin';
  if (!isWorkspaceAdmin && ctx.actor.role !== 'sales') {
    throw new CrmError('forbidden', 'sales manager permission required');
  }
  const replay = ctx.db.all<TransferRow>(
    `SELECT id AS transfer_id, transfer_key, contact_id, previous_owner_id, owner_id, group_id,
            moved_opportunities, moved_tasks, cancelled_call_intents, reason
       FROM crm_sales_transfers WHERE transfer_key = ?`,
    input.transfer_key,
  )[0];
  if (replay !== undefined) {
    if (!isWorkspaceAdmin) {
      if (!isSalesGroupManager(ctx, replay.group_id))
        throw notFound('sales group', replay.group_id);
      const currentContact = contacts.getContactRow(ctx, replay.contact_id);
      if (
        currentContact.owner_id === null ||
        salesContactAssignmentGroupId(ctx, currentContact.id, currentContact.owner_id) !==
          replay.group_id
      ) {
        throw notFound('contact', input.contact_id);
      }
    }
    if (
      replay.contact_id !== input.contact_id ||
      replay.previous_owner_id !== input.expected_owner_id ||
      replay.owner_id !== input.new_owner_id ||
      replay.group_id !== input.group_id ||
      replay.reason !== input.reason.trim()
    ) {
      throw new CrmError('conflict', 'transfer key was already used for a different transfer');
    }
    return transferResult(replay, true);
  }

  const contact = contacts.getContactRow(ctx, input.contact_id);
  if (contact.owner_id !== input.expected_owner_id) {
    throw new CrmError('conflict', 'contact owner changed; reload before transferring');
  }
  if (contact.owner_id === input.new_owner_id) {
    throw new CrmError('validation_failed', 'contact is already assigned to this seller');
  }
  const group = ctx.db.all<{ enabled: number }>(
    `SELECT enabled FROM crm_sales_groups WHERE id = ? AND deleted_at IS NULL`,
    input.group_id,
  )[0];
  if (group?.enabled !== 1) throw notFound('sales group', input.group_id);
  const targetMember = ctx.db.all<{ member_role: string }>(
    `SELECT member_role FROM crm_sales_group_members
      WHERE group_id = ? AND user_id = ? AND active = 1`,
    input.group_id,
    input.new_owner_id,
  )[0];
  if (targetMember?.member_role !== 'seller')
    throw notFound('sales group member', input.new_owner_id);

  if (!isWorkspaceAdmin) {
    if (!isSalesGroupManager(ctx, input.group_id)) throw notFound('sales group', input.group_id);
    if (contact.owner_id === null) {
      const waitingGroups = ctx.db.all<{ group_id: string | null }>(
        `SELECT DISTINCT group_id FROM crm_sales_assignment_requests
          WHERE contact_id = ? AND state = 'waiting'`,
        contact.id,
      );
      if (
        waitingGroups.length === 0 ||
        waitingGroups.some(({ group_id }) => group_id !== input.group_id)
      ) {
        throw notFound('contact', input.contact_id);
      }
    } else if (
      salesContactAssignmentGroupId(ctx, contact.id, contact.owner_id) !== input.group_id
    ) {
      throw notFound('contact', input.contact_id);
    }
  }

  const opportunities = ctx.db.all<{ id: string; owner_id: string | null }>(
    `SELECT id, owner_id FROM crm_opportunities
      WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL ORDER BY created_at, id`,
    input.contact_id,
  );
  if (opportunities.some(({ owner_id }) => owner_id !== null && owner_id !== contact.owner_id)) {
    throw new CrmError(
      'conflict',
      'open opportunities have inconsistent owners; review before transfer',
    );
  }

  const now = ctx.now();
  contacts.updateContact(ctx, { id: contact.id, data: { owner_id: input.new_owner_id } });
  for (const opportunity of opportunities) {
    deals.updateOpportunity(ctx, {
      id: opportunity.id,
      data: { owner_id: input.new_owner_id },
    });
  }
  const openTasks = ctx.db.all<{ id: string }>(
    `SELECT task.id FROM crm_tasks task
      WHERE task.contact_id = ? AND task.status = 'open' AND task.deleted_at IS NULL
        AND task.assigned_to IS ?
        AND NOT EXISTS (SELECT 1 FROM crm_sales_booking_tasks booking WHERE booking.task_id = task.id)`,
    input.contact_id,
    contact.owner_id,
  );
  for (const task of openTasks) {
    calendar.updateTask(ctx, { id: task.id, data: { assigned_to: input.new_owner_id } });
  }
  const cancelledCallIntents = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_sales_call_intents WHERE contact_id = ? AND status = 'open'`,
    input.contact_id,
  );
  ctx.db.run(
    `UPDATE crm_sales_call_intents SET status = 'cancelled', version = version + 1, updated_at = ?
      WHERE contact_id = ? AND status = 'open'`,
    now,
    input.contact_id,
  );
  ctx.db.run(
    `UPDATE crm_sales_assignment_history SET ended_at = ?
      WHERE contact_id = ? AND ended_at IS NULL`,
    now,
    input.contact_id,
  );
  ctx.db.run(
    `INSERT INTO crm_sales_assignment_history
       (id, contact_id, group_id, user_id, source_type, reason, started_at)
     VALUES (?, ?, ?, ?, 'manual', ?, ?)`,
    ctx.newId(),
    input.contact_id,
    input.group_id,
    input.new_owner_id,
    input.reason.trim(),
    now,
  );

  const tasksByOpportunity = new Map<string, string>();
  for (const opportunity of opportunities) {
    const task = ctx.db.all<{ id: string }>(
      `SELECT task.id FROM crm_tasks task
        WHERE task.opportunity_id = ? AND task.status = 'open' AND task.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM crm_sales_booking_tasks booking WHERE booking.task_id = task.id)
        ORDER BY task.due_at IS NULL, task.due_at, task.id LIMIT 1`,
      opportunity.id,
    )[0];
    if (task !== undefined) tasksByOpportunity.set(opportunity.id, task.id);
  }
  ctx.db.run(
    `UPDATE crm_sales_assignment_requests SET state = 'assigned', assigned_to = ?, assigned_at = ?,
        version = version + 1, updated_at = ?
      WHERE contact_id = ? AND state = 'waiting'`,
    input.new_owner_id,
    now,
    now,
    input.contact_id,
  );
  for (const [opportunityId, taskId] of tasksByOpportunity) {
    ctx.db.run(
      `UPDATE crm_sales_assignment_requests SET task_id = ?
        WHERE contact_id = ? AND opportunity_id = ? AND assigned_to = ?`,
      taskId,
      input.contact_id,
      opportunityId,
      input.new_owner_id,
    );
  }

  const transferId = ctx.newId();
  ctx.db.run(
    `INSERT INTO crm_sales_transfers
      (id, transfer_key, contact_id, previous_owner_id, owner_id, group_id, reason,
       moved_opportunities, moved_tasks, cancelled_call_intents, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    transferId,
    input.transfer_key,
    input.contact_id,
    contact.owner_id,
    input.new_owner_id,
    input.group_id,
    input.reason.trim(),
    opportunities.length,
    openTasks.length,
    cancelledCallIntents.length,
    ctx.actor.id,
    now,
  );
  emit(ctx, 'sales.contact.transferred', {
    contactId: input.contact_id,
    previousOwnerId: contact.owner_id,
    ownerId: input.new_owner_id,
    groupId: input.group_id,
    opportunityCount: opportunities.length,
    taskCount: openTasks.length,
  });
  return {
    transfer_id: transferId,
    contact_id: input.contact_id,
    previous_owner_id: contact.owner_id,
    owner_id: input.new_owner_id,
    moved_opportunities: opportunities.length,
    moved_tasks: openTasks.length,
    cancelled_call_intents: cancelledCallIntents.length,
    replayed: false,
  };
}

export function transferSalesContactsBatch(
  ctx: CrmContext,
  input: TransferSalesBatchInput,
): TransferSalesBatchResult {
  const rows = [];
  const seen = new Set<string>();
  for (const row of input.rows) {
    if (seen.has(row.contact_id)) {
      rows.push({
        contact_id: row.contact_id,
        transfer_id: null,
        status: 'failed' as const,
        code: 'validation_failed',
        message: 'contact appears more than once in this batch',
        replayed: false,
      });
      continue;
    }
    seen.add(row.contact_id);
    try {
      const result = ctx.db.transaction(() =>
        transferSalesContact(ctx, {
          transfer_key: `${input.batch_key}:${row.contact_id}`,
          contact_id: row.contact_id,
          expected_owner_id: row.expected_owner_id,
          new_owner_id: input.new_owner_id,
          group_id: input.group_id,
          reason: row.reason,
        }),
      );
      rows.push({
        contact_id: row.contact_id,
        transfer_id: result.transfer_id,
        status: 'transferred' as const,
        code: null,
        message: null,
        replayed: result.replayed,
      });
    } catch (error) {
      if (!(error instanceof CrmError)) throw error;
      rows.push({
        contact_id: row.contact_id,
        transfer_id: null,
        status: 'failed' as const,
        code: error.code,
        message: error.message,
        replayed: false,
      });
    }
  }
  const transferred = rows.filter((row) => row.status === 'transferred').length;
  return {
    data: rows,
    total: rows.length,
    transferred,
    failed: rows.length - transferred,
  };
}

function transferResult(row: TransferRow, replayed: boolean): TransferSalesContactResult {
  return {
    transfer_id: row.transfer_id,
    contact_id: row.contact_id,
    previous_owner_id: row.previous_owner_id,
    owner_id: row.owner_id,
    moved_opportunities: row.moved_opportunities,
    moved_tasks: row.moved_tasks,
    cancelled_call_intents: row.cancelled_call_intents,
    replayed,
  };
}
