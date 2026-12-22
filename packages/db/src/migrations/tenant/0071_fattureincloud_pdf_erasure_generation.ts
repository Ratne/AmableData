import type { Migration } from '../types';

/** Fences old and in-flight private PDF uploads across contact erasure. */
export const t0071FattureInCloudPdfErasureGeneration: Migration = {
  id: 71,
  name: 'fattureincloud_pdf_erasure_generation',
  statements: [
    'ALTER TABLE crm_contacts ADD COLUMN fic_pdf_erasure_generation INTEGER NOT NULL DEFAULT 0 CHECK (fic_pdf_erasure_generation >= 0)',
    'ALTER TABLE crm_contacts ADD COLUMN fic_pdf_erasure_active INTEGER NOT NULL DEFAULT 0 CHECK (fic_pdf_erasure_active IN (0, 1))',
    'ALTER TABLE crm_fic_documents ADD COLUMN pdf_erasure_generation INTEGER NOT NULL DEFAULT 0 CHECK (pdf_erasure_generation >= 0)',
  ],
};
