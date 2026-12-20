import type { Migration } from '../types';

/** Reply aliases and normalized incoming replies for one-to-one CRM email. */
export const t0057SalesEmailReplies: Migration = {
  id: 57,
  name: 'sales_email_replies',
  statements: [
    `CREATE TABLE crm_sales_email_aliases (
      token_hash TEXT PRIMARY KEY,
      request_key TEXT NOT NULL UNIQUE,
      request_id TEXT NOT NULL UNIQUE,
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      reply_address TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_by TEXT,
      created_at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    `CREATE INDEX crm_sales_email_aliases_contact ON crm_sales_email_aliases (contact_id, created_at)`,
    `CREATE TABLE crm_sales_email_replies (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL REFERENCES crm_sales_email_aliases (token_hash),
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      message_id TEXT,
      from_email TEXT NOT NULL,
      subject TEXT,
      body_text TEXT NOT NULL,
      has_attachments INTEGER NOT NULL DEFAULT 0 CHECK (has_attachments IN (0, 1)),
      received_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX crm_sales_email_replies_message
      ON crm_sales_email_replies (token_hash, message_id) WHERE message_id IS NOT NULL`,
    `CREATE INDEX crm_sales_email_replies_contact
      ON crm_sales_email_replies (contact_id, received_at DESC, id DESC)`,
  ],
};
