import type { Migration } from '../types';

/** Gives each pending R2 upload its own lock token and immutable object key. */
export const t0065SalesRecordingAttempts: Migration = {
  id: 65,
  name: 'sales_recording_attempts',
  statements: ['ALTER TABLE crm_sales_recordings ADD COLUMN upload_attempt_key TEXT'],
};
