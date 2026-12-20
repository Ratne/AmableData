import type { Migration } from '../types';

/** Durable source deduplication and commercial interest on existing opportunities. */
export const t0049SalesIntakes: Migration = {
  id: 49,
  name: 'sales_intakes',
  statements: [
    `ALTER TABLE crm_opportunities ADD COLUMN sales_interest_key TEXT`,
    `CREATE UNIQUE INDEX crm_opportunities_sales_open_interest
      ON crm_opportunities (contact_id, pipeline_id, sales_interest_key)
      WHERE deleted_at IS NULL AND status = 'open' AND sales_interest_key IS NOT NULL`,
    `ALTER TABLE crm_sales_assignment_requests ADD COLUMN pipeline_id TEXT`,
    `ALTER TABLE crm_sales_assignment_requests ADD COLUMN interest_key TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE crm_sales_assignment_requests ADD COLUMN task_id TEXT REFERENCES crm_tasks (id)`,
    `CREATE INDEX crm_sales_assignment_requests_contact_interest
      ON crm_sales_assignment_requests (contact_id, pipeline_id, interest_key, state, received_at)`,
  ],
};
