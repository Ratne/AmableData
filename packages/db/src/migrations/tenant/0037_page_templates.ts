import type { Migration } from '../types';

/**
 * Synced templates: a page row of kind `template` holds a block (header, footer,
 * CTA) that pages show by reference. `template_sync` is the outcome of the last
 * "Update pages" (JSON), shown in the template editor.
 */
export const t0037PageTemplates: Migration = {
  id: 37,
  name: 'page_templates',
  statements: [
    `ALTER TABLE page_pages ADD COLUMN kind TEXT NOT NULL DEFAULT 'page'`,
    `ALTER TABLE page_pages ADD COLUMN template_sync TEXT`,
  ],
};
