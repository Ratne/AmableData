import type { Migration } from '../types';

/** Explicit operator confirmation for corrected remote invoice identity fields. */
export const t0068FattureInCloudRemoteCorrection: Migration = {
  id: 68,
  name: 'fattureincloud_remote_correction',
  statements: [
    `ALTER TABLE crm_fic_documents
     ADD COLUMN remote_identity_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (remote_identity_confirmed IN (0, 1))`,
  ],
};
