import type { Migration } from '../types';

/** Size in pixels of the library images, measured when a page that uses them is served. */
export const t0036MediaSize: Migration = {
  id: 36,
  name: 'media_size',
  statements: [
    `ALTER TABLE media_files ADD COLUMN width INTEGER`,
    `ALTER TABLE media_files ADD COLUMN height INTEGER`,
  ],
};
