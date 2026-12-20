import type { Migration } from '../types';

/** Pipeline call follow-up rules and a workspace business-hours calendar. */
export const t0052SalesFollowUp: Migration = {
  id: 52,
  name: 'sales_follow_up',
  statements: [
    `CREATE TABLE crm_sales_follow_up_config (
      id TEXT PRIMARY KEY CHECK (id = 'workspace'),
      version INTEGER NOT NULL DEFAULT 1,
      working_days_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
      day_start TEXT NOT NULL DEFAULT '09:00',
      day_end TEXT NOT NULL DEFAULT '18:00',
      holidays_json TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE crm_sales_follow_up_rules (
      pipeline_id TEXT NOT NULL REFERENCES crm_pipelines (id),
      outcome TEXT NOT NULL CHECK (outcome IN ('answered', 'callback', 'no_answer', 'voicemail', 'busy', 'invalid_number')),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      task_title TEXT NOT NULL,
      task_type TEXT NOT NULL CHECK (task_type IN ('todo', 'call', 'email', 'meeting', 'other')),
      delay_minutes INTEGER NOT NULL CHECK (delay_minutes BETWEEN 0 AND 525600),
      version INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (pipeline_id, outcome)
    ) WITHOUT ROWID`,
  ],
};
