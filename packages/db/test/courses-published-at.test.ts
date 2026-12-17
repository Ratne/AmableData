import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * Migration 0041 on a tenant that already has courses (0040 applied first):
 * existing courses and lessons get a NULL `published_at`, new values are kept
 * and a second run changes nothing.
 */
describe('courses published_at (migration 0041)', () => {
  it('adds a nullable published_at to existing courses and lessons', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    const store = () =>
      createNodeSqliteMigrationStore(db, {
        migrationsTable: 'do_migrations',
        metaTable: 'tenant_meta',
      });
    const upTo40 = tenantMigrations.filter((m) => m.id <= 40);
    expect(upTo40.at(-1)?.id).toBe(40);
    await runMigrations(store(), upTo40);
    db.exec(
      `INSERT INTO courses (id, title, status, created_at, updated_at) VALUES ('c1', 'Corso', 'published', 1, 1)`,
    );
    db.exec(
      `INSERT INTO course_modules (id, course_id, title, created_at, updated_at) VALUES ('m1', 'c1', 'M', 1, 1)`,
    );
    db.exec(
      `INSERT INTO course_lessons (id, module_id, title, status, created_at, updated_at) VALUES ('l1', 'm1', 'L', 'published', 1, 1)`,
    );

    await runMigrations(store(), tenantMigrations);
    expect(db.prepare(`SELECT published_at FROM courses WHERE id = 'c1'`).get()).toEqual({
      published_at: null,
    });
    expect(db.prepare(`SELECT published_at FROM course_lessons WHERE id = 'l1'`).get()).toEqual({
      published_at: null,
    });

    db.exec(`UPDATE courses SET published_at = 5 WHERE id = 'c1'`);
    db.exec(`UPDATE course_lessons SET published_at = 7 WHERE id = 'l1'`);
    // Idempotent: a later boot does not re-add the columns nor touch the values.
    await runMigrations(store(), tenantMigrations);
    expect(db.prepare(`SELECT published_at FROM courses WHERE id = 'c1'`).get()).toEqual({
      published_at: 5,
    });
    expect(db.prepare(`SELECT published_at FROM course_lessons WHERE id = 'l1'`).get()).toEqual({
      published_at: 7,
    });
  });
});
