import type { Migration } from '../types';

/**
 * Folders of the Files section: a tree of their own (kind `media`), apart from
 * the landing page folders. Additive: existing files stay unfiled, and moving a
 * file never changes its public URL.
 */
export const t0038MediaFolders: Migration = {
  id: 38,
  name: 'media_folders',
  statements: [
    `CREATE TABLE media_folders (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind = 'media'),
      parent_id TEXT,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX media_folders_name ON media_folders (kind, COALESCE(parent_id, ''), name COLLATE NOCASE)`,
    `CREATE INDEX media_folders_parent ON media_folders (kind, parent_id, position)`,
    `ALTER TABLE media_files ADD COLUMN folder_id TEXT`,
    `CREATE INDEX media_files_folder ON media_files (folder_id) WHERE deleted_at IS NULL`,
  ],
};
