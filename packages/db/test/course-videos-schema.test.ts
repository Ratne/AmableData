import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { installationMigrations } from '../src/migrations/installation/index';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * Lesson videos (tenant migration 0043) and the installation transcoding queue
 * (installation migration 0024): the two slots of a lesson language, the
 * foreign key and the indexes the scheduler and the purge rely on.
 */
describe('course videos schema (tenant migration 0043)', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    await runMigrations(
      createNodeSqliteMigrationStore(db, {
        migrationsTable: 'do_migrations',
        metaTable: 'tenant_meta',
      }),
      tenantMigrations,
    );
    db.exec(`INSERT INTO courses (id, title, created_at, updated_at) VALUES ('c1', 'Corso', 1, 1)`);
    db.exec(
      `INSERT INTO course_modules (id, course_id, title, created_at, updated_at) VALUES ('m1', 'c1', 'Modulo', 1, 1)`,
    );
    db.exec(
      `INSERT INTO course_lessons (id, module_id, title, created_at, updated_at) VALUES ('l1', 'm1', 'Lezione', 1, 1)`,
    );
  });

  const insertVideo = (id: string, status: string, locale: string | null, lesson = 'l1') =>
    db
      .prepare(
        `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'k', 'a.mp4', 1, 1, 1)`,
      )
      .run(id, lesson, locale, status);

  it('keeps one ready and one pending video per lesson and language', () => {
    insertVideo('v1', 'ready', null);
    // The substitute lives next to the ready video until it is ready itself.
    insertVideo('v2', 'processing', null);
    expect(() => insertVideo('v3', 'ready', null)).toThrow(/UNIQUE/);
    expect(() => insertVideo('v4', 'failed', null)).toThrow(/UNIQUE/);
    // Another language is another slot; the base language is the NULL one.
    insertVideo('v5', 'ready', 'es');
    insertVideo('v6', 'uploading', 'es');
    // Promoting the substitute needs the old ready video out of the slot first.
    expect(() => db.exec(`UPDATE course_videos SET status = 'ready' WHERE id = 'v2'`)).toThrow(
      /UNIQUE/,
    );
    db.exec(`UPDATE course_videos SET deleted_at = 2 WHERE id = 'v1'`);
    db.exec(`UPDATE course_videos SET status = 'ready' WHERE id = 'v2'`);
    // The pending slot is free again, the trash holds as many as needed.
    insertVideo('v7', 'queued', null);
    db.exec(`UPDATE course_videos SET deleted_at = 3 WHERE id = 'v7'`);
    insertVideo('v8', 'uploading', null);
  });

  it('accepts videos of existing lessons only and defaults a new row to uploading', () => {
    expect(() => insertVideo('v1', 'uploading', null, 'ghost')).toThrow(/FOREIGN KEY/);
    db.exec(
      `INSERT INTO course_videos (id, lesson_id, source_key, source_filename, source_size, created_at, updated_at)
       VALUES ('v2', 'l1', 'k', 'a.mov', 5, 1, 1)`,
    );
    expect(db.prepare(`SELECT * FROM course_videos WHERE id = 'v2'`).get()).toMatchObject({
      status: 'uploading',
      renditions: '[]',
      attempts: 0,
      hls_files: 0,
      hls_bytes: 0,
      hls_stale: 0,
      locale: null,
    });
  });

  it('finds the videos of a lesson, trash included, and the live ones by status through indexes', () => {
    const plan = (sql: string) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => String((row as { detail: string }).detail))
        .join(' | ');
    expect(plan(`SELECT 1 FROM course_videos c WHERE c.lesson_id = 'l1'`)).toMatch(
      /USING (COVERING )?INDEX/,
    );
    expect(
      plan(
        `SELECT id FROM course_videos WHERE deleted_at IS NULL AND status = 'ready' ORDER BY updated_at`,
      ),
    ).toMatch(/course_videos_status/);
  });
});

describe('video jobs schema (installation migration 0024)', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    await runMigrations(
      createNodeSqliteMigrationStore(db, { metaTable: 'installation_meta' }),
      installationMigrations,
    );
  });

  it('keeps one job per video and finds the oldest queued one through the index', () => {
    const enqueue = (video: string, at: number) =>
      db
        .prepare(
          `INSERT INTO video_jobs (video_id, tenant_id, status, enqueued_at) VALUES (?, 't1', 'queued', ?)`,
        )
        .run(video, at);
    enqueue('v1', 20);
    enqueue('v2', 10);
    expect(() => enqueue('v1', 30)).toThrow(/UNIQUE|PRIMARY/);
    expect(
      db
        .prepare(`SELECT attempts, job_id, lease_until FROM video_jobs WHERE video_id = 'v1'`)
        .get(),
    ).toEqual({
      attempts: 0,
      job_id: null,
      lease_until: null,
    });
    const sql = `SELECT video_id FROM video_jobs WHERE status = 'queued' ORDER BY enqueued_at LIMIT 1`;
    expect(db.prepare(sql).get()).toEqual({ video_id: 'v2' });
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row) => String((row as { detail: string }).detail))
      .join(' | ');
    expect(plan).toMatch(/video_jobs_status/);
  });
});
