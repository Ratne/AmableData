import type { Migration } from '../types';

/** Enrich existing opportunity stage history with status and attribution snapshots. */
export const t0054SalesStageHistory: Migration = {
  id: 54,
  name: 'sales_stage_history',
  statements: [
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN from_status TEXT`,
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN to_status TEXT`,
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN reason TEXT`,
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN owner_id TEXT`,
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN value_minor INTEGER`,
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN currency TEXT`,
  ],
};
