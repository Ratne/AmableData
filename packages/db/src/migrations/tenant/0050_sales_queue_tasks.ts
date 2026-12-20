import type { Migration } from '../types';

/** Preserve the configured first follow-up while a lead waits to be claimed. */
export const t0050SalesQueueTasks: Migration = {
  id: 50,
  name: 'sales_queue_tasks',
  statements: [
    `ALTER TABLE crm_sales_assignment_requests ADD COLUMN first_task_title TEXT`,
    `ALTER TABLE crm_sales_assignment_requests ADD COLUMN first_task_due_at INTEGER`,
  ],
};
