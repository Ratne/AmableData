import type { Migration } from '../types';

/**
 * The transcoding queue (0024) serves the lesson videos (`course`) and the
 * videos module (`video`): the kind says which tables and folders a job uses.
 */
export const m0026VideoJobsKind: Migration = {
  id: 26,
  name: 'video_jobs_kind',
  statements: [`ALTER TABLE video_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'course'`],
};
