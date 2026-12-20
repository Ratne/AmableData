import type {
  CreateSalesGroupInput,
  SalesGroup,
  SalesSettings,
  UpdateSalesGroupInput,
  UpdateSalesSettingsInput,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { CrmError, invalid, notFound } from './errors';
import { toIso } from './util';

interface SalesGroupRow {
  id: string;
  name: string;
  mode: SalesGroup['mode'];
  time_zone: string;
  enabled: number;
  round_robin_after_user_id: string | null;
  version: number;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface SalesGroupMemberRow {
  user_id: string;
  member_role: SalesGroup['members'][number]['member_role'];
  active: number;
  round_robin: number;
  position: number;
}

interface SalesSettingsRow {
  enabled: number;
  default_group_id: string | null;
  time_zone: string;
  recordings_enabled: number;
  recordings_policy_reference: string | null;
  recordings_retention_days: number;
  version: number;
}

function assertTimeZone(value: string): void {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw invalid('time_zone', 'time_zone must be a valid IANA timezone');
  }
}

function settingsRow(ctx: CrmContext): SalesSettingsRow | undefined {
  return ctx.db.all<SalesSettingsRow>(
    `SELECT enabled, default_group_id, time_zone, recordings_enabled,
            recordings_policy_reference, recordings_retention_days, version
       FROM crm_sales_settings WHERE id = 'workspace'`,
  )[0];
}

export function getSalesSettings(ctx: CrmContext): SalesSettings {
  const row = settingsRow(ctx);
  return {
    enabled: row?.enabled === 1,
    default_group_id: row?.default_group_id ?? null,
    time_zone: row?.time_zone ?? 'Europe/Rome',
    recordings_enabled: row?.recordings_enabled === 1,
    recordings_policy_reference: row?.recordings_policy_reference ?? null,
    recordings_retention_days: row?.recordings_retention_days ?? 30,
    version: row?.version ?? 0,
  };
}

export function updateSalesSettings(
  ctx: CrmContext,
  input: UpdateSalesSettingsInput,
): SalesSettings {
  const current = getSalesSettings(ctx);
  if (input.version !== current.version) {
    throw new CrmError('conflict', 'sales settings changed; reload before saving');
  }
  const enabled = input.enabled ?? current.enabled;
  const timeZone = input.time_zone ?? current.time_zone;
  const defaultGroupId =
    input.default_group_id === undefined ? current.default_group_id : input.default_group_id;
  const recordingsEnabled = input.recordings_enabled ?? current.recordings_enabled;
  const recordingPolicyReference =
    input.recordings_policy_reference === undefined
      ? current.recordings_policy_reference
      : input.recordings_policy_reference;
  const recordingsRetentionDays =
    input.recordings_retention_days ?? current.recordings_retention_days;
  assertTimeZone(timeZone);
  if (recordingsEnabled && recordingPolicyReference === null) {
    throw invalid(
      'recordings_policy_reference',
      'a policy reference is required before recordings can be enabled',
    );
  }
  if (defaultGroupId !== null) {
    const group = ctx.db.all<{ enabled: number }>(
      `SELECT enabled FROM crm_sales_groups WHERE id = ? AND deleted_at IS NULL`,
      defaultGroupId,
    )[0];
    if (group === undefined || group.enabled !== 1) {
      throw invalid('default_group_id', 'default group must exist and be enabled');
    }
  }
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_sales_settings
       (id, enabled, default_group_id, time_zone, recordings_enabled, recordings_policy_reference,
        recordings_retention_days, version, updated_by, updated_at)
     VALUES ('workspace', ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled,
       default_group_id = excluded.default_group_id,
       time_zone = excluded.time_zone,
       recordings_enabled = excluded.recordings_enabled,
       recordings_policy_reference = excluded.recordings_policy_reference,
       recordings_retention_days = excluded.recordings_retention_days,
       version = crm_sales_settings.version + 1,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
    enabled ? 1 : 0,
    defaultGroupId,
    timeZone,
    recordingsEnabled ? 1 : 0,
    recordingPolicyReference,
    recordingsRetentionDays,
    ctx.actor.id,
    now,
  );
  return getSalesSettings(ctx);
}

export function assertSalesEnabled(ctx: CrmContext): void {
  if (ctx.actor.role === 'sales' && !getSalesSettings(ctx).enabled) {
    throw new CrmError('forbidden', 'sales workspace is disabled');
  }
}

/** Stops removed workspace members from receiving future round-robin assignments. */
export function deactivateSalesMembership(
  ctx: CrmContext,
  input: { user_id: string },
): { user_id: string; groups_updated: number } {
  if (
    ctx.actor.type !== 'user' ||
    (ctx.actor.role !== 'owner' && ctx.actor.role !== 'admin' && ctx.actor.id !== input.user_id)
  ) {
    throw new CrmError('forbidden', 'workspace admin permission required');
  }
  const groupsUpdated =
    ctx.db.all<{ count: number }>(
      `SELECT COUNT(*) AS count FROM crm_sales_group_members WHERE user_id = ? AND active = 1`,
      input.user_id,
    )[0]?.count ?? 0;
  ctx.db.run(
    `UPDATE crm_sales_group_members SET active = 0, round_robin = 0
      WHERE user_id = ? AND active = 1`,
    input.user_id,
  );
  return { user_id: input.user_id, groups_updated: groupsUpdated };
}

export function listSalesGroups(ctx: CrmContext): SalesGroup[] {
  assertSalesEnabled(ctx);
  const rows =
    ctx.actor.role === 'sales' && ctx.actor.id !== null
      ? ctx.db.all<SalesGroupRow>(
          `SELECT g.* FROM crm_sales_groups g
           WHERE EXISTS (
             SELECT 1 FROM crm_sales_group_members m
              WHERE m.group_id = g.id AND m.user_id = ? AND m.active = 1
           ) AND g.enabled = 1 AND g.deleted_at IS NULL
           ORDER BY g.name COLLATE NOCASE, g.id`,
          ctx.actor.id,
        )
      : ctx.db.all<SalesGroupRow>(
          `SELECT * FROM crm_sales_groups WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`,
        );
  return rows.map((row) => salesGroupFromRow(ctx, row));
}

export function createSalesGroup(ctx: CrmContext, input: CreateSalesGroupInput): SalesGroup {
  assertTimeZone(input.time_zone ?? getSalesSettings(ctx).time_zone);
  assertUniqueMembers(input.members.map((member) => member.user_id));
  if (
    ctx.db.all<{ id: string }>(
      `SELECT id FROM crm_sales_groups WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL`,
      input.name.trim(),
    )[0] !== undefined
  ) {
    throw new CrmError('conflict', 'a sales group with this name already exists');
  }
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_sales_groups
       (id, name, mode, time_zone, enabled, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.name.trim(),
    input.mode,
    input.time_zone ?? getSalesSettings(ctx).time_zone,
    input.enabled === false ? 0 : 1,
    ctx.actor.id,
    now,
    now,
  );
  replaceGroupMembers(ctx, id, input.members);
  return getSalesGroup(ctx, { id });
}

export function updateSalesGroup(
  ctx: CrmContext,
  input: UpdateSalesGroupInput & { id: string },
): SalesGroup {
  const current = ctx.db.all<SalesGroupRow>(
    `SELECT * FROM crm_sales_groups WHERE id = ? AND deleted_at IS NULL`,
    input.id,
  )[0];
  if (current === undefined) throw notFound('sales group', input.id);
  if (current.version !== input.version) {
    throw new CrmError('conflict', 'sales group changed; reload before saving');
  }
  if (ctx.actor.role === 'sales')
    throw new CrmError('forbidden', 'workspace admin permission required');
  if (
    input.name !== undefined &&
    ctx.db.all<{ id: string }>(
      `SELECT id FROM crm_sales_groups
        WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL AND id <> ?`,
      input.name.trim(),
      input.id,
    )[0] !== undefined
  ) {
    throw new CrmError('conflict', 'a sales group with this name already exists');
  }
  const timeZone = input.time_zone ?? current.time_zone;
  assertTimeZone(timeZone);
  if (input.members !== undefined) {
    assertUniqueMembers(input.members.map((member) => member.user_id));
  }
  ctx.db.run(
    `UPDATE crm_sales_groups
        SET name = ?, mode = ?, time_zone = ?, enabled = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND version = ?`,
    input.name?.trim() ?? current.name,
    input.mode ?? current.mode,
    timeZone,
    input.enabled === undefined ? current.enabled : input.enabled ? 1 : 0,
    ctx.now(),
    input.id,
    input.version,
  );
  if (input.members !== undefined) replaceGroupMembers(ctx, input.id, input.members);
  return getSalesGroup(ctx, { id: input.id });
}

export function getSalesGroup(ctx: CrmContext, input: { id: string }): SalesGroup {
  const row = ctx.db.all<SalesGroupRow>(
    `SELECT * FROM crm_sales_groups WHERE id = ? AND deleted_at IS NULL`,
    input.id,
  )[0];
  if (row === undefined) throw notFound('sales group', input.id);
  if (ctx.actor.role === 'sales') {
    assertSalesEnabled(ctx);
    const member = ctx.db.all<{ active: number }>(
      `SELECT active FROM crm_sales_group_members WHERE group_id = ? AND user_id = ?`,
      input.id,
      ctx.actor.id,
    )[0];
    if (member?.active !== 1 || row.enabled !== 1) throw notFound('sales group', input.id);
  }
  return salesGroupFromRow(ctx, row);
}

export function salesGroupScopeOwnerIds(ctx: CrmContext): string[] {
  if (ctx.actor.role !== 'sales' || ctx.actor.id === null) return [];
  assertSalesEnabled(ctx);
  const managedMembers = ctx.db.all<{ user_id: string }>(
    `SELECT DISTINCT member.user_id
       FROM crm_sales_group_members manager
       JOIN crm_sales_groups group_row ON group_row.id = manager.group_id
       JOIN crm_sales_group_members member ON member.group_id = manager.group_id
      WHERE manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
        AND member.active = 1 AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
      ORDER BY member.user_id`,
    ctx.actor.id,
  );
  return [...new Set([ctx.actor.id, ...managedMembers.map(({ user_id }) => user_id)])];
}

/** SQL scope for a contact row. Managers are scoped by the assignment's group, not only its owner. */
export function salesContactScope(
  ctx: CrmContext,
  alias: string,
): { sql: string; params: string[] } | null {
  if (ctx.actor.role !== 'sales') return null;
  assertSalesEnabled(ctx);
  if (ctx.actor.id === null) return { sql: '0', params: [] };
  if (!/^[a-z][a-z0-9_]*$/.test(alias)) throw new CrmError('internal_error', 'invalid SQL alias');
  return {
    sql: `(${alias}.owner_id = ? OR EXISTS (
      SELECT 1 FROM crm_sales_assignment_history assignment
      JOIN crm_sales_group_members manager ON manager.group_id = assignment.group_id
      JOIN crm_sales_groups group_row ON group_row.id = assignment.group_id
      WHERE assignment.contact_id = ${alias}.id AND assignment.user_id = ${alias}.owner_id
        AND assignment.ended_at IS NULL AND manager.user_id = ?
        AND manager.member_role = 'manager' AND manager.active = 1
        AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
    ) OR (
      NOT EXISTS (
        SELECT 1 FROM crm_sales_assignment_history current_assignment
        WHERE current_assignment.contact_id = ${alias}.id AND current_assignment.ended_at IS NULL
      ) AND EXISTS (
        SELECT 1 FROM crm_sales_group_members member
        JOIN crm_sales_group_members manager ON manager.group_id = member.group_id
        JOIN crm_sales_groups group_row ON group_row.id = member.group_id
        WHERE member.user_id = ${alias}.owner_id AND member.member_role IN ('seller', 'manager') AND member.active = 1
          AND manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
          AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
          AND 1 = (
            SELECT COUNT(DISTINCT candidate.group_id) FROM crm_sales_group_members candidate
            JOIN crm_sales_groups candidate_group ON candidate_group.id = candidate.group_id
            WHERE candidate.user_id = ${alias}.owner_id AND candidate.member_role IN ('seller', 'manager')
              AND candidate.active = 1 AND candidate_group.enabled = 1
              AND candidate_group.deleted_at IS NULL
          )
      )
    ))`,
    params: [ctx.actor.id, ctx.actor.id, ctx.actor.id],
  };
}

export function isSalesContactVisible(ctx: CrmContext, contactId: string): boolean {
  const scope = salesContactScope(ctx, 'contact_row');
  if (scope === null) return true;
  if (scope.sql === '0') return false;
  return (
    ctx.db.all<{ present: number }>(
      `SELECT 1 AS present FROM crm_contacts contact_row
        WHERE contact_row.id = ? AND contact_row.deleted_at IS NULL AND ${scope.sql}`,
      contactId,
      ...scope.params,
    )[0] !== undefined
  );
}

/** Resolve the current assignment group, refusing to guess for a multi-group seller. */
export function salesContactAssignmentGroupId(
  ctx: CrmContext,
  contactId: string,
  ownerId: string,
): string | null {
  const history = ctx.db.all<{ user_id: string; group_id: string | null }>(
    `SELECT user_id, group_id FROM crm_sales_assignment_history
      WHERE contact_id = ? AND ended_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 2`,
    contactId,
  );
  if (history.length > 1) return null;
  if (history.length === 1)
    return history[0]?.user_id === ownerId ? (history[0]?.group_id ?? null) : null;
  const groups = ctx.db.all<{ group_id: string }>(
    `SELECT DISTINCT member.group_id FROM crm_sales_group_members member
      JOIN crm_sales_groups group_row ON group_row.id = member.group_id
      WHERE member.user_id = ? AND member.member_role IN ('seller', 'manager') AND member.active = 1
        AND group_row.enabled = 1 AND group_row.deleted_at IS NULL`,
    ownerId,
  );
  return groups.length === 1 ? (groups[0]?.group_id ?? null) : null;
}

export function isSalesGroupManager(ctx: CrmContext, groupId: string): boolean {
  return (
    ctx.actor.id !== null &&
    ctx.db.all<{ present: number }>(
      `SELECT 1 AS present FROM crm_sales_group_members
        WHERE group_id = ? AND user_id = ? AND member_role = 'manager' AND active = 1
          AND EXISTS (
            SELECT 1 FROM crm_sales_groups g
             WHERE g.id = crm_sales_group_members.group_id AND g.enabled = 1 AND g.deleted_at IS NULL
          )`,
      groupId,
      ctx.actor.id,
    )[0] !== undefined
  );
}

function salesGroupFromRow(ctx: CrmContext, row: SalesGroupRow): SalesGroup {
  const members = ctx.db.all<SalesGroupMemberRow>(
    `SELECT user_id, member_role, active, round_robin, position
       FROM crm_sales_group_members WHERE group_id = ? ORDER BY position, user_id`,
    row.id,
  );
  return {
    id: row.id,
    name: row.name,
    mode: row.mode,
    time_zone: row.time_zone,
    enabled: row.enabled === 1,
    round_robin_after_user_id: row.round_robin_after_user_id,
    version: row.version,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    members: members.map((member) => ({
      user_id: member.user_id,
      member_role: member.member_role,
      active: member.active === 1,
      round_robin: member.round_robin === 1,
      position: member.position,
      name: null,
    })),
  };
}

function replaceGroupMembers(
  ctx: CrmContext,
  groupId: string,
  members: CreateSalesGroupInput['members'],
): void {
  ctx.db.run(`DELETE FROM crm_sales_group_members WHERE group_id = ?`, groupId);
  for (const member of members) {
    ctx.db.run(
      `INSERT INTO crm_sales_group_members
         (group_id, user_id, member_role, active, round_robin, position)
       VALUES (?, ?, ?, ?, ?, ?)`,
      groupId,
      member.user_id,
      member.member_role,
      member.active ? 1 : 0,
      member.round_robin ? 1 : 0,
      member.position,
    );
  }
}

function assertUniqueMembers(userIds: readonly string[]): void {
  if (new Set(userIds).size !== userIds.length) {
    throw invalid('members', 'a user can only appear once in a sales group');
  }
}
