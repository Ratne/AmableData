import type { Migration } from '../types';

/** Support assignment-to-first-call joins by contact, seller and call time. */
export const t0062SalesLatencyIndex: Migration = {
  id: 62,
  name: 'sales_latency_index',
  statements: [
    `CREATE INDEX crm_sales_calls_contact_seller_date
       ON crm_sales_calls (contact_id, seller_id, started_at)`,
  ],
};
