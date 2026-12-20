import type { Migration } from '../types';

/** Durable, idempotent audit of seller ownership transfers. */
export const t0053SalesTransfers: Migration = {
  id: 53,
  name: 'sales_transfers',
  statements: [
    `CREATE TABLE crm_sales_transfers (
      id TEXT PRIMARY KEY,
      transfer_key TEXT NOT NULL UNIQUE,
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      previous_owner_id TEXT,
      owner_id TEXT NOT NULL,
      group_id TEXT NOT NULL REFERENCES crm_sales_groups (id),
      reason TEXT NOT NULL,
      moved_opportunities INTEGER NOT NULL DEFAULT 0,
      moved_tasks INTEGER NOT NULL DEFAULT 0,
      cancelled_call_intents INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX crm_sales_transfers_contact
      ON crm_sales_transfers (contact_id, created_at, id)`,
  ],
};
