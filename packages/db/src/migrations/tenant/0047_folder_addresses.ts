import type { Migration } from '../types';

/**
 * Landing page folders with a domain.
 *
 * - `folders.host`: the domain of every page in the folder and its subfolders;
 *   `folders.slug`: the path segment a subfolder adds (`/name`), '' for none.
 * - `page_pages.folder_path`: the part of `path` given by the folders. The
 *   address stays stored whole in `host` + `path`, so serving a page never
 *   reads the folders.
 * - `page_redirects`: addresses a published page had before. `host` is without
 *   `www.` ('' = the `/p/<slug>` address of the workspace). Pages that already
 *   have a domain were shown there too, the first domain when several had the
 *   path: those links are kept.
 */
export const t0047FolderAddresses: Migration = {
  id: 47,
  name: 'folder_addresses',
  statements: [
    `ALTER TABLE folders ADD COLUMN host TEXT`,
    `ALTER TABLE folders ADD COLUMN slug TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE page_pages ADD COLUMN folder_path TEXT NOT NULL DEFAULT ''`,
    `CREATE TABLE page_redirects (
      host TEXT NOT NULL,
      path TEXT NOT NULL,
      page_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (host, path)
    )`,
    `INSERT OR IGNORE INTO page_redirects (host, path, page_id, created_at)
     SELECT '', path, id, unixepoch() * 1000 FROM page_pages
     WHERE host IS NOT NULL AND status = 'published' AND deleted_at IS NULL AND kind = 'page'
     ORDER BY host`,
  ],
};
