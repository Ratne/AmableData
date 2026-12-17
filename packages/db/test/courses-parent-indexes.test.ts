import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * The purge of the courses trash checks that no row, live or deleted, still
 * references a parent (`NOT EXISTS (SELECT 1 FROM child c WHERE c.fk = ?)`),
 * and SQLite runs the same lookup for the foreign keys when a parent row is
 * deleted. The indexes of migration 0040 cover live rows only, so without
 * the plain ones of 0042 each lookup scans the whole child table.
 */
describe('courses parent indexes (migration 0042)', () => {
  it('finds the children of a parent, deleted ones included, through an index', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    await runMigrations(
      createNodeSqliteMigrationStore(db, {
        migrationsTable: 'do_migrations',
        metaTable: 'tenant_meta',
      }),
      tenantMigrations,
    );
    const children = [
      ['course_lesson_files', 'lesson_id'],
      ['course_lessons', 'module_id'],
      ['course_modules', 'course_id'],
      ['courses', 'event_id'],
    ] as const;
    for (const [table, fk] of children) {
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM ${table} c WHERE c.${fk} = ?`)
        .all('x')
        .map((row) => String((row as { detail: string }).detail))
        .join(' | ');
      expect(plan, table).toMatch(/USING (COVERING )?INDEX/);
    }
  });
});
