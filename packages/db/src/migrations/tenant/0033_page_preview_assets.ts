import type { Migration } from '../types';

export const t0033PagePreviewAssets: Migration = {
  id: 33,
  name: 'page_preview_assets',
  statements: [
    'ALTER TABLE page_pages ADD COLUMN restrict_preview_assets INTEGER NOT NULL DEFAULT 0',
  ],
};
