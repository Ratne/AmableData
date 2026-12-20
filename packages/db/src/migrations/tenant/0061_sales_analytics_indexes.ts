import type { Migration } from '../types';

/** Index the date-first sales analytics scans and filtered group pages. */
export const t0061SalesAnalyticsIndexes: Migration = {
  id: 61,
  name: 'sales_analytics_indexes',
  statements: [
    `CREATE INDEX crm_sales_calls_report_date
       ON crm_sales_calls (started_at DESC, id DESC)`,
    `CREATE INDEX crm_sales_calls_report_group_date
       ON crm_sales_calls (group_id, started_at DESC, id DESC)`,
  ],
};
