import type { Migration } from '../types';

/** Private, versioned one-to-one email drafts per salesperson and contact. */
export const t0058SalesEmailDrafts: Migration = {
  id: 58,
  name: 'sales_email_drafts',
  statements: [
    `CREATE TABLE crm_sales_email_drafts (
      id TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      seller_id TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      body_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (contact_id, seller_id)
    )`,
  ],
};
