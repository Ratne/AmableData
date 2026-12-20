import type { Migration } from '../types';

/** Sales-owned bookings have one host task, kept in sync with the booking lifecycle. */
export const t0056SalesBookingTasks: Migration = {
  id: 56,
  name: 'sales_booking_tasks',
  statements: [
    `CREATE TABLE crm_sales_booking_tasks (
      booking_id TEXT PRIMARY KEY REFERENCES booking_bookings (id),
      task_id TEXT NOT NULL UNIQUE REFERENCES crm_tasks (id),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    `CREATE INDEX crm_sales_booking_tasks_task ON crm_sales_booking_tasks (task_id)`,
  ],
};
