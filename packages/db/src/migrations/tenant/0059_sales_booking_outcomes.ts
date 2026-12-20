import type { Migration } from '../types';

/** Host-reported booking outcomes stay separate from the contact owner. */
export const t0059SalesBookingOutcomes: Migration = {
  id: 59,
  name: 'sales_booking_outcomes',
  statements: [
    `CREATE TABLE crm_sales_booking_outcomes (
      booking_id TEXT PRIMARY KEY REFERENCES booking_bookings (id),
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      host_id TEXT NOT NULL,
      owner_id TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('attended', 'no_show', 'reschedule')),
      note TEXT,
      version INTEGER NOT NULL CHECK (version > 0),
      owner_task_id TEXT REFERENCES crm_tasks (id),
      reported_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    `CREATE INDEX crm_sales_booking_outcomes_contact ON crm_sales_booking_outcomes (contact_id, reported_at DESC)`,
    `CREATE INDEX crm_sales_booking_outcomes_owner ON crm_sales_booking_outcomes (owner_id, reported_at DESC)`,
  ],
};
