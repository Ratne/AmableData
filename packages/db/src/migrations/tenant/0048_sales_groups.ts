import type { Migration } from '../types';

/** Sales workspace settings, teams, queue tickets and ownership episodes. */
export const t0048SalesGroups: Migration = {
  id: 48,
  name: 'sales_groups',
  statements: [
    `CREATE TABLE crm_sales_settings (
      id TEXT PRIMARY KEY CHECK (id = 'workspace'),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      default_group_id TEXT,
      time_zone TEXT NOT NULL DEFAULT 'Europe/Rome',
      version INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE crm_sales_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('round_robin', 'manual', 'queue')),
      time_zone TEXT NOT NULL DEFAULT 'Europe/Rome',
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      round_robin_after_user_id TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE UNIQUE INDEX crm_sales_groups_name
      ON crm_sales_groups (name COLLATE NOCASE) WHERE deleted_at IS NULL`,
    `CREATE TABLE crm_sales_group_members (
      group_id TEXT NOT NULL REFERENCES crm_sales_groups (id),
      user_id TEXT NOT NULL,
      member_role TEXT NOT NULL CHECK (member_role IN ('seller', 'manager')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      round_robin INTEGER NOT NULL DEFAULT 1 CHECK (round_robin IN (0, 1)),
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, user_id)
    ) WITHOUT ROWID`,
    `CREATE INDEX crm_sales_group_members_user
      ON crm_sales_group_members (user_id, active, group_id)`,
    `CREATE TABLE crm_sales_assignment_requests (
      id TEXT PRIMARY KEY,
      source_key TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL,
      source_label TEXT NOT NULL,
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      opportunity_id TEXT REFERENCES crm_opportunities (id),
      group_id TEXT REFERENCES crm_sales_groups (id),
      state TEXT NOT NULL CHECK (state IN ('waiting', 'assigned', 'cancelled')),
      assigned_to TEXT,
      assigned_at INTEGER,
      received_at INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX crm_sales_assignment_requests_group_state
      ON crm_sales_assignment_requests (group_id, state, received_at, id)`,
    `CREATE TABLE crm_sales_assignment_history (
      id TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      group_id TEXT,
      user_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      reason TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER
    )`,
    `CREATE UNIQUE INDEX crm_sales_assignment_current
      ON crm_sales_assignment_history (contact_id) WHERE ended_at IS NULL`,
    `CREATE INDEX crm_sales_assignment_user_history
      ON crm_sales_assignment_history (user_id, started_at, ended_at)`,
  ],
};
