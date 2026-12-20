import type { Migration } from '../types';

/** First confirmed positive payment per canonical CRM contact. */
export const t0055SalesCustomers: Migration = {
  id: 55,
  name: 'sales_customers',
  statements: [
    `CREATE TABLE crm_sales_first_payments (
      contact_id TEXT PRIMARY KEY REFERENCES crm_contacts (id),
      payment_id TEXT NOT NULL UNIQUE REFERENCES crm_payments (id),
      order_id TEXT NOT NULL REFERENCES crm_orders (id),
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      currency TEXT NOT NULL,
      paid_at INTEGER NOT NULL,
      seller_id TEXT,
      group_id TEXT,
      recorded_at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    `CREATE INDEX crm_sales_first_payments_date
      ON crm_sales_first_payments (paid_at, seller_id, group_id)`,
  ],
};
