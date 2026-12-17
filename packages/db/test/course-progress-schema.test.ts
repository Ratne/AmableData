import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { latestSchemaVersion } from '../src/migrations/types';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * Student progress (tenant migration 0045): one progress row per contact and
 * lesson, one enrollment per contact and course with the denormalized
 * counters, and the indexes the per-course reads and sorted lists use.
 */
describe('course progress schema (tenant migration 0045)', () => {
  let db: DatabaseSync;
  const store = () =>
    createNodeSqliteMigrationStore(db, {
      migrationsTable: 'do_migrations',
      metaTable: 'tenant_meta',
    });

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    await runMigrations(store(), tenantMigrations);
  });

  const progress = (contact: string, lesson: string) =>
    db
      .prepare(
        `INSERT INTO course_progress (contact_id, lesson_id, course_id, started_at, updated_at) VALUES (?, ?, 'k1', 1, 1)`,
      )
      .run(contact, lesson);
  const enrollment = (contact: string, course: string) =>
    db
      .prepare(
        `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at) VALUES (?, ?, 1, 1)`,
      )
      .run(contact, course);

  it('keeps one row per contact and lesson, and per contact and course, with zero defaults', () => {
    progress('c1', 'l1');
    progress('c1', 'l2');
    progress('c2', 'l1');
    expect(() => progress('c1', 'l1')).toThrow(/UNIQUE|PRIMARY/);
    expect(
      db
        .prepare(
          `SELECT last_position_s, max_position_s, watched_s, duration_s, last_tick_at, completed_at, completed_by, completed_event_at
           FROM course_progress WHERE contact_id = 'c1' AND lesson_id = 'l1'`,
        )
        .get(),
    ).toEqual({
      last_position_s: 0,
      max_position_s: 0,
      watched_s: 0,
      duration_s: null,
      last_tick_at: null,
      completed_at: null,
      completed_by: null,
      completed_event_at: null,
    });
    enrollment('c1', 'k1');
    enrollment('c2', 'k1');
    expect(() => enrollment('c1', 'k1')).toThrow(/UNIQUE|PRIMARY/);
    expect(
      db
        .prepare(
          `SELECT completed_lessons, watched_s, completed_at, completed_event_at FROM course_enrollments WHERE contact_id = 'c1'`,
        )
        .get(),
    ).toEqual({ completed_lessons: 0, watched_s: 0, completed_at: null, completed_event_at: null });
  });

  it('indexes progress by course and by lesson, enrollments by each sort of the student list', () => {
    const indexes = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('course_progress', 'course_enrollments') AND sql IS NOT NULL ORDER BY name`,
      )
      .all()
      .map((r) => (r as { name: string }).name);
    // 0046 adds the enrollments of a course in contact order and the partial indexes of the completion.
    expect(indexes).toEqual([
      'course_enrollments_activity',
      'course_enrollments_course',
      'course_enrollments_done',
      'course_enrollments_open',
      'course_enrollments_progress',
      'course_enrollments_watched',
      'course_progress_course',
      'course_progress_lesson',
    ]);
    const plan = (sql: string) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => (r as { detail: string }).detail)
        .join(' ');
    expect(
      plan(`SELECT * FROM course_progress WHERE course_id = 'k1' AND contact_id = 'c1'`),
    ).toContain('course_progress_course');
    expect(plan(`SELECT * FROM course_progress WHERE lesson_id = 'l1'`)).toContain(
      'course_progress_lesson',
    );
    expect(
      plan(
        `SELECT contact_id FROM course_enrollments WHERE course_id = 'k1' AND (completed_lessons, contact_id) < (3, 'c9')
         ORDER BY completed_lessons DESC, contact_id DESC LIMIT 50`,
      ),
    ).toContain('course_enrollments_progress');
    expect(
      plan(
        `SELECT contact_id FROM course_enrollments WHERE course_id = 'k1' ORDER BY watched_s DESC, contact_id DESC LIMIT 50`,
      ),
    ).toContain('course_enrollments_watched');
  });

  it('is applied once: a second run keeps the rows', async () => {
    progress('c1', 'l1');
    await runMigrations(store(), tenantMigrations);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM course_progress`).get()).toEqual({ n: 1 });
    expect(db.prepare(`SELECT value FROM tenant_meta WHERE key = 'schema_version'`).get()).toEqual({
      value: String(latestSchemaVersion(tenantMigrations)),
    });
  });
});
