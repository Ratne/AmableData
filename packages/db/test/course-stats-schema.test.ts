import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * Report aggregates and batched rebuilds (tenant migration 0046): the
 * aggregates of existing progress are filled once, the triggers keep them
 * on every write (contacts in the trash left out, contacts a rebuild has not
 * reached yet left to it), and the completion updates read the partial
 * indexes only.
 */
describe('course stats schema (tenant migration 0046)', () => {
  let db: DatabaseSync;
  const store = () =>
    createNodeSqliteMigrationStore(db, {
      migrationsTable: 'do_migrations',
      metaTable: 'tenant_meta',
    });
  const before46 = tenantMigrations.filter((m) => m.id < 46);

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
  });

  const contact = (id: string, deleted = false) =>
    db
      .prepare(
        `INSERT INTO crm_contacts (id, created_at, updated_at, deleted_at) VALUES (?, 1, 1, ?)`,
      )
      .run(id, deleted ? 1 : null);
  const progress = (
    contactId: string,
    lesson: string,
    row: { watched: number; duration: number | null; max: number; done: boolean },
  ) =>
    db
      .prepare(
        `INSERT INTO course_progress (contact_id, lesson_id, course_id, watched_s, duration_s, max_position_s,
           completed_at, started_at, updated_at) VALUES (?, ?, 'k1', ?, ?, ?, ?, 1, 1)`,
      )
      .run(contactId, lesson, row.watched, row.duration, row.max, row.done ? 1 : null);
  const enrollment = (contactId: string, done: boolean) =>
    db
      .prepare(
        `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at, completed_at)
         VALUES (?, 'k1', 1, 1, ?)`,
      )
      .run(contactId, done ? 1 : null);
  const lessonStats = () =>
    db
      .prepare(
        `SELECT lesson_id, course_id, started, completed, video_rows, watched_sum, ratio_sum
         FROM course_lesson_stats ORDER BY lesson_id`,
      )
      .all();
  const courseStats = () => db.prepare(`SELECT * FROM course_stats`).all();

  it('fills the aggregates of the progress already there, without contacts in the trash', async () => {
    await runMigrations(store(), before46);
    contact('c1');
    contact('c2');
    contact('gone', true);
    progress('c1', 'l1', { watched: 30, duration: 100, max: 50, done: true });
    progress('c2', 'l1', { watched: 10, duration: null, max: 0, done: false });
    progress('gone', 'l1', { watched: 99, duration: 100, max: 100, done: true });
    enrollment('c1', true);
    enrollment('c2', false);
    enrollment('gone', true);
    await runMigrations(store(), tenantMigrations);
    expect(lessonStats()).toEqual([
      {
        lesson_id: 'l1',
        course_id: 'k1',
        started: 2,
        completed: 1,
        video_rows: 1,
        watched_sum: 30,
        ratio_sum: 0.5,
      },
    ]);
    expect(courseStats()).toEqual([{ course_id: 'k1', students: 2, completed: 1 }]);
  });

  it('keeps them on inserts, updates, deletes and contacts moving in and out of the trash', async () => {
    await runMigrations(store(), tenantMigrations);
    contact('c1');
    contact('c2');
    progress('c1', 'l1', { watched: 30, duration: 100, max: 50, done: false });
    progress('c2', 'l1', { watched: 10, duration: 40, max: 60, done: true });
    enrollment('c1', false);
    enrollment('c2', true);
    db.prepare(
      `UPDATE course_progress SET completed_at = 5, max_position_s = 100 WHERE contact_id = 'c1'`,
    ).run();
    db.prepare(`UPDATE course_enrollments SET completed_at = 5 WHERE contact_id = 'c1'`).run();
    expect(lessonStats()).toEqual([
      {
        lesson_id: 'l1',
        course_id: 'k1',
        started: 2,
        completed: 2,
        video_rows: 2,
        watched_sum: 40,
        ratio_sum: 2,
      },
    ]);
    expect(courseStats()).toEqual([{ course_id: 'k1', students: 2, completed: 2 }]);

    db.prepare(`UPDATE crm_contacts SET deleted_at = 9 WHERE id = 'c2'`).run();
    // A change of a contact in the trash is not counted; it comes back with the contact.
    db.prepare(`UPDATE course_progress SET watched_s = 20 WHERE contact_id = 'c2'`).run();
    expect(lessonStats()).toMatchObject([
      { started: 1, completed: 1, watched_sum: 30, ratio_sum: 1 },
    ]);
    expect(courseStats()).toEqual([{ course_id: 'k1', students: 1, completed: 1 }]);
    db.prepare(`UPDATE crm_contacts SET deleted_at = NULL WHERE id = 'c2'`).run();
    expect(lessonStats()).toMatchObject([
      { started: 2, completed: 2, watched_sum: 50, ratio_sum: 2 },
    ]);
    expect(courseStats()).toEqual([{ course_id: 'k1', students: 2, completed: 2 }]);

    db.prepare(`DELETE FROM course_progress WHERE contact_id = 'c1'`).run();
    db.prepare(`DELETE FROM course_enrollments WHERE contact_id = 'c1'`).run();
    expect(lessonStats()).toMatchObject([
      { started: 1, completed: 1, watched_sum: 20, ratio_sum: 1 },
    ]);
    expect(courseStats()).toEqual([{ course_id: 'k1', students: 1, completed: 1 }]);

    // A rebuild running on the course: contacts past its cursor are its business.
    db.prepare(
      `INSERT INTO course_recalc (course_id, after, stats, queued_at) VALUES ('k1', 'c1', 1, 1)`,
    ).run();
    db.prepare(`UPDATE course_progress SET completed_at = NULL WHERE contact_id = 'c2'`).run();
    expect(lessonStats()).toMatchObject([{ started: 1, completed: 1 }]);
    db.prepare(`UPDATE course_recalc SET after = 'c2'`).run();
    db.prepare(`UPDATE course_progress SET completed_at = 7 WHERE contact_id = 'c2'`).run();
    expect(lessonStats()).toMatchObject([{ started: 1, completed: 2 }]);
  });

  it('reads only the completed or the open enrollments of a course to settle their state', async () => {
    await runMigrations(store(), tenantMigrations);
    const plan = (sql: string) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => (r as { detail: string }).detail)
        .join(' ');
    expect(
      plan(
        `UPDATE course_enrollments INDEXED BY course_enrollments_done SET completed_at = NULL
         WHERE course_id = 'k1' AND completed_at IS NOT NULL AND completed_lessons < 3`,
      ),
    ).toContain('course_enrollments_done (course_id=? AND completed_lessons<?)');
    expect(
      plan(
        `UPDATE course_enrollments INDEXED BY course_enrollments_open SET completed_at = 1
         WHERE course_id = 'k1' AND completed_at IS NULL AND completed_lessons >= 3`,
      ),
    ).toContain('course_enrollments_open (course_id=? AND completed_lessons>?)');
    expect(
      plan(
        `SELECT contact_id FROM course_enrollments WHERE course_id = 'k1' AND contact_id > 'c1'
         ORDER BY contact_id LIMIT 1000`,
      ),
    ).toContain('course_enrollments_course');
  });
});
