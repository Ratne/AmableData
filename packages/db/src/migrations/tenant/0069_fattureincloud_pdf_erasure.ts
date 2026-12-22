import type { Migration } from '../types';

/** Keeps the immutable document ledger valid while marking private PDF copies erased. */
export const t0069FattureInCloudPdfErasure: Migration = {
  id: 69,
  name: 'fattureincloud_pdf_erasure',
  statements: [`ALTER TABLE crm_fic_documents ADD COLUMN pdf_erased_at INTEGER`],
};
