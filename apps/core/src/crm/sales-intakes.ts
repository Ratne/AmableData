import type { CreateSalesIntakeInput, SalesIntakeResult } from '@amable/api-types';
import type { CrmContext } from './context';
import * as calendar from './calendar';
import * as contacts from './contacts';
import * as deals from './deals';
import { CrmError, invalid, notFound } from './errors';
import { emit } from './events';
import { salesFirstTaskDueAt } from './sales-follow-up';
import { assertSalesEnabled, getSalesSettings, isSalesContactVisible } from './sales-groups';
import { parseIsoMs, toIso } from './util';

interface AssignmentRow {
  id: string;
  source_type: CreateSalesIntakeInput['source_type'];
  contact_id: string;
  opportunity_id: string;
  pipeline_id: string | null;
  interest_key: string;
  state: 'waiting' | 'assigned' | 'cancelled';
  assigned_to: string | null;
  task_id: string | null;
}

interface SalesGroupDispatchRow {
  id: string;
  mode: 'round_robin' | 'manual' | 'queue';
  enabled: number;
  round_robin_after_user_id: string | null;
}

export function createSalesIntake(
  ctx: CrmContext,
  input: CreateSalesIntakeInput,
): SalesIntakeResult {
  assertSalesEnabled(ctx);
  const sourceKey = input.source_key.trim();
  const interestKey = input.interest_key.trim().toLocaleLowerCase('en');
  const contact = contacts.getContactRow(ctx, input.contact_id);
  const originalOwnerId = contact.owner_id;
  if (ctx.actor.role === 'sales' && !isSalesContactVisible(ctx, contact.id)) {
    throw notFound('contact', input.contact_id);
  }
  const replay = ctx.db.all<AssignmentRow>(
    `SELECT id, source_type, contact_id, opportunity_id, pipeline_id, interest_key,
            state, assigned_to, task_id
       FROM crm_sales_assignment_requests WHERE source_key = ?`,
    sourceKey,
  )[0];
  if (replay !== undefined) {
    if (
      replay.source_type !== input.source_type ||
      replay.contact_id !== input.contact_id ||
      (input.pipeline_id !== undefined && replay.pipeline_id !== input.pipeline_id) ||
      replay.interest_key !== interestKey
    ) {
      throw new CrmError('conflict', 'source key was already used for a different sales intake');
    }
    return resultFromRow(replay, true);
  }

  const pipelineId = resolvePipelineId(ctx, input.pipeline_id);
  assertOpenStage(ctx, pipelineId, input.stage_id);
  const priorWaiting = ctx.db.all<{ group_id: string | null }>(
    `SELECT group_id FROM crm_sales_assignment_requests
      WHERE contact_id = ? AND state = 'waiting' ORDER BY received_at, id LIMIT 1`,
    input.contact_id,
  )[0];
  const requestedGroupId =
    input.assignee_id == null && contact.owner_id === null && priorWaiting !== undefined
      ? priorWaiting.group_id
      : (input.group_id ?? getSalesSettings(ctx).default_group_id);
  const keepInQueue =
    contact.owner_id === null && priorWaiting !== undefined && input.assignee_id == null;
  let ownerId = contact.owner_id;
  const openOwners = ctx.db.all<{ owner_id: string | null }>(
    `SELECT DISTINCT owner_id FROM crm_opportunities
       WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL`,
    input.contact_id,
  );
  if (
    (ownerId === null && openOwners.some((row) => row.owner_id !== null)) ||
    (ownerId !== null && openOwners.some((row) => row.owner_id !== ownerId))
  ) {
    throw new CrmError(
      'conflict',
      'contact and open opportunities have different owners; review ownership before starting a sale',
    );
  }
  if (ctx.actor.role === 'sales') {
    if (ownerId === null || !isSalesContactVisible(ctx, input.contact_id))
      throw notFound('contact', input.contact_id);
    if (input.group_id != null || input.assignee_id != null) {
      throw new CrmError('forbidden', 'sales users cannot select an owner or group');
    }
  } else if (ownerId !== null && input.assignee_id != null && input.assignee_id !== ownerId) {
    throw new CrmError('conflict', 'the contact already has a different owner; transfer it first');
  }

  const pipelineInterest = ctx.db.all<{
    id: string;
    owner_id: string | null;
    stage_id: string;
  }>(
    `SELECT id, owner_id, stage_id FROM crm_opportunities
       WHERE contact_id = ? AND pipeline_id = ? AND sales_interest_key = ?
         AND status = 'open' AND deleted_at IS NULL
       LIMIT 1`,
    input.contact_id,
    pipelineId,
    interestKey,
  )[0];
  let opportunityId: string;
  let existing = false;
  let existingTaskId: string | null = null;

  if (pipelineInterest !== undefined) {
    existing = true;
    opportunityId = pipelineInterest.id;
    if (ownerId === null) ownerId = pipelineInterest.owner_id;
    if (
      ctx.actor.role === 'sales' &&
      ownerId !== null &&
      !isSalesContactVisible(ctx, input.contact_id)
    ) {
      throw notFound('contact', input.contact_id);
    }
    if (ownerId !== null && input.assignee_id != null && input.assignee_id !== ownerId) {
      throw new CrmError(
        'conflict',
        'the contact already has a different owner; transfer it first',
      );
    }
    if (ownerId === null && ctx.actor.role !== 'sales' && !keepInQueue) {
      ownerId = chooseOwner(ctx, requestedGroupId, input.assignee_id);
    }
    if (ownerId !== null && originalOwnerId === null) {
      contacts.updateContact(ctx, { id: input.contact_id, data: { owner_id: ownerId } });
      startOwnershipHistory(ctx, input.contact_id, ownerId, requestedGroupId, input.source_type);
    }
    existingTaskId =
      ctx.db.all<{ id: string }>(
        `SELECT id FROM crm_tasks WHERE opportunity_id = ? AND assigned_to = ?
           AND status = 'open' AND deleted_at IS NULL
         ORDER BY due_at IS NULL, due_at, id LIMIT 1`,
        pipelineInterest.id,
        ownerId,
      )[0]?.id ?? null;
    if (pipelineInterest.owner_id !== ownerId) {
      deals.updateOpportunity(ctx, { id: pipelineInterest.id, data: { owner_id: ownerId } });
    }
    if (ownerId === null) {
      const waiting = ctx.db.all<AssignmentRow>(
        `SELECT id, source_type, contact_id, opportunity_id, pipeline_id, interest_key,
                state, assigned_to, task_id
           FROM crm_sales_assignment_requests
          WHERE contact_id = ? AND pipeline_id = ? AND interest_key = ? AND state = 'waiting'
          ORDER BY received_at, id LIMIT 1`,
        input.contact_id,
        pipelineId,
        interestKey,
      )[0];
      if (waiting !== undefined) return resultFromRow(waiting, true);
    } else if (existingTaskId === null) {
      const dueAt = firstTaskDueAt(ctx, input);
      existingTaskId = createFirstTask(ctx, input, input.contact_id, opportunityId, ownerId, dueAt);
      deals.updateOpportunity(ctx, {
        id: opportunityId,
        data: {
          owner_id: ownerId,
          next_action: input.first_task_title ?? 'Prima telefonata',
          next_action_at: dueAt === null ? null : toIso(parseIsoMs(dueAt, 'first_task_due_at')),
        },
      });
    }
  } else {
    if (ownerId === null && !keepInQueue)
      ownerId = chooseOwner(ctx, requestedGroupId, input.assignee_id);
    if (ownerId !== null && originalOwnerId === null) {
      contacts.updateContact(ctx, { id: input.contact_id, data: { owner_id: ownerId } });
      startOwnershipHistory(ctx, input.contact_id, ownerId, requestedGroupId, input.source_type);
    }
    const dueAt = firstTaskDueAt(ctx, input);
    const dueMs = dueAt === null ? null : parseIsoMs(dueAt, 'first_task_due_at');
    const opportunity = deals.createOpportunity(ctx, {
      title: input.opportunity_title,
      pipeline_id: pipelineId,
      ...(input.stage_id === undefined ? {} : { stage_id: input.stage_id }),
      contact_id: input.contact_id,
      owner_id: ownerId,
      next_action: ownerId === null ? null : (input.first_task_title ?? 'Prima telefonata'),
      next_action_at: ownerId === null || dueMs === null ? null : toIso(dueMs),
    });
    opportunityId = opportunity.id;
    ctx.db.run(
      `UPDATE crm_opportunities SET sales_interest_key = ? WHERE id = ?`,
      interestKey,
      opportunityId,
    );
    if (ownerId !== null)
      existingTaskId = createFirstTask(ctx, input, input.contact_id, opportunityId, ownerId, dueAt);
  }

  if (originalOwnerId === null && ownerId !== null) {
    const openOpportunities = ctx.db.all<{
      id: string;
      owner_id: string | null;
      next_action: string | null;
      next_action_at: number | null;
    }>(
      `SELECT id, owner_id, next_action, next_action_at FROM crm_opportunities
        WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL ORDER BY created_at, id`,
      input.contact_id,
    );
    const tasksByOpportunity = new Map<string, string>();
    for (const opportunity of openOpportunities) {
      if (opportunity.owner_id !== ownerId) {
        deals.updateOpportunity(ctx, { id: opportunity.id, data: { owner_id: ownerId } });
      }
      const tasks = ctx.db.all<{ id: string; assigned_to: string | null }>(
        `SELECT id, assigned_to FROM crm_tasks
          WHERE opportunity_id = ? AND status = 'open' AND deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM crm_sales_booking_tasks booking WHERE booking.task_id = crm_tasks.id)
          ORDER BY due_at IS NULL, due_at, id`,
        opportunity.id,
      );
      let taskId = tasks[0]?.id;
      for (const task of tasks) {
        if (task.assigned_to !== ownerId)
          calendar.updateTask(ctx, { id: task.id, data: { assigned_to: ownerId } });
      }
      if (taskId === undefined) {
        const pending = ctx.db.all<{
          first_task_title: string | null;
          first_task_due_at: number | null;
        }>(
          `SELECT first_task_title, first_task_due_at FROM crm_sales_assignment_requests
            WHERE contact_id = ? AND opportunity_id = ? AND state = 'waiting'
            ORDER BY received_at, id LIMIT 1`,
          input.contact_id,
          opportunity.id,
        )[0];
        const dueAt =
          pending?.first_task_due_at === null || pending?.first_task_due_at === undefined
            ? salesFirstTaskDueAt(ctx)
            : new Date(pending.first_task_due_at).toISOString();
        taskId = createFirstTask(
          ctx,
          {
            ...input,
            first_task_title:
              pending?.first_task_title ?? opportunity.next_action ?? 'Prima telefonata',
          },
          input.contact_id,
          opportunity.id,
          ownerId,
          dueAt,
        );
        deals.updateOpportunity(ctx, {
          id: opportunity.id,
          data: {
            owner_id: ownerId,
            next_action: pending?.first_task_title ?? opportunity.next_action ?? 'Prima telefonata',
            next_action_at: dueAt,
          },
        });
      }
      tasksByOpportunity.set(opportunity.id, taskId);
    }
    ctx.db.run(
      `UPDATE crm_sales_assignment_requests SET state = 'assigned', assigned_to = ?, assigned_at = ?,
          version = version + 1, updated_at = ?
        WHERE contact_id = ? AND state = 'waiting'`,
      ownerId,
      ctx.now(),
      ctx.now(),
      input.contact_id,
    );
    for (const [openOpportunityId, taskId] of tasksByOpportunity) {
      ctx.db.run(
        `UPDATE crm_sales_assignment_requests SET task_id = ?
          WHERE contact_id = ? AND opportunity_id = ? AND assigned_to = ?`,
        taskId,
        input.contact_id,
        openOpportunityId,
        ownerId,
      );
    }
  }

  const state = ownerId === null ? 'waiting' : 'assigned';
  const assignedAt = ownerId === null ? null : ctx.now();
  const requestId = ctx.newId();
  const receivedAt = ctx.now();
  const queuedDueAt = ownerId === null ? firstTaskDueAt(ctx, input) : null;
  ctx.db.run(
    `INSERT INTO crm_sales_assignment_requests
       (id, source_key, source_type, source_label, contact_id, opportunity_id, group_id,
        state, assigned_to, assigned_at, received_at, version, created_at, updated_at,
        pipeline_id, interest_key, task_id, first_task_title, first_task_due_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    requestId,
    sourceKey,
    input.source_type,
    input.source_label.trim(),
    input.contact_id,
    opportunityId,
    requestedGroupId,
    state,
    ownerId,
    assignedAt,
    receivedAt,
    receivedAt,
    receivedAt,
    pipelineId,
    interestKey,
    existingTaskId,
    ownerId === null ? (input.first_task_title ?? 'Prima telefonata') : null,
    queuedDueAt === null ? null : parseIsoMs(queuedDueAt, 'first_task_due_at'),
  );
  emit(
    ctx,
    'sales.intake.created',
    {
      contactId: input.contact_id,
      opportunityId,
      assignedTo: ownerId,
      state,
      sourceType: input.source_type,
    },
    { sourceLabel: input.source_label.trim(), existing },
  );
  return {
    state,
    opportunity_id: opportunityId,
    assignment_request_id: requestId,
    assigned_to: ownerId,
    task_id: existingTaskId,
    existing,
  };
}

function resultFromRow(row: AssignmentRow, existing: boolean): SalesIntakeResult {
  return {
    state: row.state === 'waiting' ? 'waiting' : 'assigned',
    opportunity_id: row.opportunity_id,
    assignment_request_id: row.id,
    assigned_to: row.assigned_to,
    task_id: row.task_id,
    existing,
  };
}

function resolvePipelineId(ctx: CrmContext, pipelineId: string | undefined): string {
  if (pipelineId !== undefined) {
    const exists = ctx.db.all<{ id: string }>(
      `SELECT id FROM crm_pipelines WHERE id = ? AND deleted_at IS NULL`,
      pipelineId,
    )[0];
    if (exists === undefined) throw notFound('pipeline', pipelineId);
    return pipelineId;
  }
  const fallback = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_pipelines WHERE deleted_at IS NULL
     ORDER BY is_default DESC, position, id LIMIT 1`,
  )[0];
  if (fallback === undefined)
    throw invalid('pipeline_id', 'create a pipeline before starting sales');
  return fallback.id;
}

function assertOpenStage(ctx: CrmContext, pipelineId: string, stageId: string | undefined): void {
  const stage =
    stageId === undefined
      ? ctx.db.all<{ id: string; kind: string }>(
          `SELECT id, kind FROM crm_pipeline_stages WHERE pipeline_id = ? AND deleted_at IS NULL
           ORDER BY position, id LIMIT 1`,
          pipelineId,
        )[0]
      : ctx.db.all<{ id: string; kind: string }>(
          `SELECT id, kind FROM crm_pipeline_stages
            WHERE id = ? AND pipeline_id = ? AND deleted_at IS NULL`,
          stageId,
          pipelineId,
        )[0];
  if (stage === undefined) throw notFound('stage', stageId ?? pipelineId);
  if (stage.kind !== 'open')
    throw invalid('stage_id', 'a sales intake must start in an open stage');
}

function chooseOwner(
  ctx: CrmContext,
  groupId: string | null,
  assigneeId: string | null | undefined,
): string | null {
  if (ctx.actor.role === 'sales') {
    throw new CrmError('forbidden', 'unassigned contacts must be claimed from the sales queue');
  }
  if (assigneeId != null) {
    assertGroupAssignment(ctx, groupId, assigneeId);
    return assigneeId;
  }
  if (groupId === null) return null;
  const group = getDispatchGroup(ctx, groupId);
  return group.mode === 'round_robin' ? assignRoundRobin(ctx, group) : null;
}

function firstTaskDueAt(ctx: CrmContext, input: CreateSalesIntakeInput): string | null {
  return input.first_task_due_at === undefined ? salesFirstTaskDueAt(ctx) : input.first_task_due_at;
}

function createFirstTask(
  ctx: CrmContext,
  input: CreateSalesIntakeInput,
  contactId: string,
  opportunityId: string,
  assigneeId: string,
  dueAt: string | null,
): string {
  const task = calendar.createTask(ctx, {
    title: input.first_task_title ?? 'Prima telefonata',
    type: 'call',
    priority: 'normal',
    assigned_to: assigneeId,
    contact_id: contactId,
    opportunity_id: opportunityId,
    due_at: dueAt,
  });
  return task.id;
}

function getDispatchGroup(ctx: CrmContext, groupId: string): SalesGroupDispatchRow {
  const group = ctx.db.all<SalesGroupDispatchRow>(
    `SELECT id, mode, enabled, round_robin_after_user_id
       FROM crm_sales_groups WHERE id = ? AND deleted_at IS NULL`,
    groupId,
  )[0];
  if (group === undefined || group.enabled !== 1) throw notFound('sales group', groupId);
  return group;
}

function assertGroupAssignment(ctx: CrmContext, groupId: string | null, assigneeId: string): void {
  if (groupId === null) return;
  getDispatchGroup(ctx, groupId);
  const member = ctx.db.all<{ active: number }>(
    `SELECT active FROM crm_sales_group_members WHERE group_id = ? AND user_id = ?`,
    groupId,
    assigneeId,
  )[0];
  if (member?.active !== 1) throw invalid('assignee_id', 'assignee is not active in this group');
}

function assignRoundRobin(ctx: CrmContext, group: SalesGroupDispatchRow): string {
  const members = ctx.db.all<{ user_id: string }>(
    `SELECT user_id FROM crm_sales_group_members
       WHERE group_id = ? AND active = 1 AND round_robin = 1
       ORDER BY position, user_id`,
    group.id,
  );
  if (members.length === 0)
    throw invalid('group_id', 'sales group has no eligible round-robin members');
  const lastIndex = members.findIndex(
    (member) => member.user_id === group.round_robin_after_user_id,
  );
  const selected = members[(lastIndex + 1) % members.length]!.user_id;
  ctx.db.run(
    `UPDATE crm_sales_groups SET round_robin_after_user_id = ? WHERE id = ?`,
    selected,
    group.id,
  );
  return selected;
}

function startOwnershipHistory(
  ctx: CrmContext,
  contactId: string,
  ownerId: string,
  groupId: string | null,
  sourceType: CreateSalesIntakeInput['source_type'],
): void {
  const current = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_sales_assignment_history WHERE contact_id = ? AND ended_at IS NULL`,
    contactId,
  )[0];
  if (current !== undefined) return;
  ctx.db.run(
    `INSERT INTO crm_sales_assignment_history
       (id, contact_id, group_id, user_id, source_type, reason, started_at)
     VALUES (?, ?, ?, ?, ?, 'sales intake', ?)`,
    ctx.newId(),
    contactId,
    groupId,
    ownerId,
    sourceType,
    ctx.now(),
  );
}
