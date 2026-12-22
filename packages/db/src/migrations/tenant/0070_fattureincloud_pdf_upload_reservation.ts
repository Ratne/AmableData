import type { Migration } from '../types';

/** Makes private PDF uploads visible to contact erasure before the R2 write starts. */
export const t0070FattureInCloudPdfUploadReservation: Migration = {
  id: 70,
  name: 'fattureincloud_pdf_upload_reservation',
  statements: ['ALTER TABLE crm_fic_documents ADD COLUMN pdf_upload_r2_key TEXT'],
};
