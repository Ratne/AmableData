import type { Migration } from '../types';

/** CSS and head/footer HTML shared by the landing pages of a folder (and of its subfolders). */
export const t0035FolderCode: Migration = {
  id: 35,
  name: 'folder_code',
  statements: [
    `ALTER TABLE folders ADD COLUMN css TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE folders ADD COLUMN head_html TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE folders ADD COLUMN footer_html TEXT NOT NULL DEFAULT ''`,
  ],
};
