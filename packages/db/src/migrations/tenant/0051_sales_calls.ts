import type { Migration } from '../types';

/** Durable manual call intents and confirmed seller call outcomes. */
export const t0051SalesCalls: Migration = {
  id: 51,
  name: 'sales_calls',
  statements: [
    `CREATE TABLE crm_sales_call_intents (
      id TEXT PRIMARY KEY,
      intent_key TEXT NOT NULL,
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      opportunity_id TEXT REFERENCES crm_opportunities (id),
      task_id TEXT REFERENCES crm_tasks (id),
      seller_id TEXT NOT NULL,
      group_id TEXT,
      started_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'recorded', 'cancelled')),
      version INTEGER NOT NULL DEFAULT 1,
      record_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (seller_id, intent_key)
    )`,
    `CREATE INDEX crm_sales_call_intents_contact
      ON crm_sales_call_intents (contact_id, status, started_at, id)`,
    `CREATE TABLE crm_sales_calls (
      id TEXT PRIMARY KEY,
      intent_id TEXT NOT NULL UNIQUE REFERENCES crm_sales_call_intents (id),
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      opportunity_id TEXT REFERENCES crm_opportunities (id),
      task_id TEXT REFERENCES crm_tasks (id),
      seller_id TEXT NOT NULL,
      group_id TEXT,
      started_at INTEGER NOT NULL,
      recorded_at INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('answered', 'callback', 'no_answer', 'voicemail', 'busy', 'invalid_number')),
      duration_seconds INTEGER,
      note TEXT,
      next_task_id TEXT REFERENCES crm_tasks (id),
      version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX crm_sales_calls_contact
      ON crm_sales_calls (contact_id, started_at DESC, id DESC)`,
    `CREATE INDEX crm_sales_calls_seller
      ON crm_sales_calls (seller_id, started_at, id)`,
  ],
};
