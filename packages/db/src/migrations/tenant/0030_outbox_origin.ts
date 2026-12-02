import type { Migration } from '../types';

export const t0030OutboxOrigin: Migration = {
  id: 30,
  name: 'outbox_origin',
  statements: [
    `ALTER TABLE crm_outbox ADD COLUMN suppress_outbound INTEGER NOT NULL DEFAULT 0
     CHECK (suppress_outbound IN (0, 1))`,
  ],
};
