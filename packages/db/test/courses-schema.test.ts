import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * Behaviour of the courses schema (migration 0040) that the generic runner
 * test does not exercise: primary keys, the chapter/subtitle unique track
 * index, foreign keys and the kept CHECKs. Foreign keys are switched on like
 * in the Durable Object's SQLite.
 */
describe('courses schema (migration 0040)', () => {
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
    db.exec(
      `INSERT INTO crm_tags (id, name, created_at, updated_at) VALUES ('tag1', 'Accesso', 1, 1)`,
    );
    db.exec(`INSERT INTO courses (id, title, created_at, updated_at) VALUES ('c1', 'Corso', 1, 1)`);
    db.exec(
      `INSERT INTO course_modules (id, course_id, title, created_at, updated_at) VALUES ('m1', 'c1', 'Modulo', 1, 1)`,
    );
    db.exec(
      `INSERT INTO course_lessons (id, module_id, title, created_at, updated_at) VALUES ('l1', 'm1', 'Lezione', 1, 1)`,
    );
  });

  const insertTrack = (id: string, role: string, locale: string | null) =>
    db
      .prepare(
        `INSERT INTO course_lesson_files (id, lesson_id, role, locale, r2_key, filename, content_type, size, created_at, updated_at)
         VALUES (?, 'l1', ?, ?, 'k', 'f.vtt', 'text/vtt', 1, 1, 1)`,
      )
      .run(id, role, locale);

  it('allows one live chapter/subtitle track per lesson and locale, attachments unlimited', () => {
    insertTrack('f1', 'subtitle', null);
    expect(() => insertTrack('f2', 'subtitle', null)).toThrow(/UNIQUE/);
    insertTrack('f3', 'subtitle', 'es');
    insertTrack('f4', 'chapter', null);
    insertTrack('f5', 'attachment', null);
    insertTrack('f6', 'attachment', null);
    // A soft-deleted track frees its slot.
    db.exec(`UPDATE course_lesson_files SET deleted_at = 2 WHERE id = 'f1'`);
    insertTrack('f7', 'subtitle', null);
  });

  it('keeps one access rule per entity and tag, and only real CRM tags', () => {
    const insertRule = (tagId: string, mode: string) =>
      db
        .prepare(
          `INSERT INTO course_access_tags (entity_kind, entity_id, tag_id, mode, created_at)
           VALUES ('course', 'c1', ?, ?, 1)`,
        )
        .run(tagId, mode);
    insertRule('tag1', 'include');
    // The same tag cannot also exclude the same entity.
    expect(() => insertRule('tag1', 'exclude')).toThrow(/UNIQUE|PRIMARY/);
    expect(() => insertRule('ghost', 'include')).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.exec(
        `INSERT INTO course_access_tags (entity_kind, entity_id, tag_id, mode, created_at)
         VALUES ('course', 'c2', 'tag1', 'both', 1)`,
      ),
    ).toThrow(/CHECK/);
  });

  it('keeps one translation per entity and locale and the stable CHECKs', () => {
    db.exec(
      `INSERT INTO course_translations (entity_kind, entity_id, locale, title, created_at, updated_at)
       VALUES ('course', 'c1', 'es', 'Curso', 1, 1)`,
    );
    expect(() =>
      db.exec(
        `INSERT INTO course_translations (entity_kind, entity_id, locale, title, created_at, updated_at)
         VALUES ('course', 'c1', 'es', 'Otra', 1, 1)`,
      ),
    ).toThrow(/UNIQUE|PRIMARY/);
    expect(() => db.exec(`UPDATE course_modules SET lessons_desc = 2 WHERE id = 'm1'`)).toThrow(
      /CHECK/,
    );
    expect(() => db.exec(`UPDATE courses SET tag_match_mode = 'some' WHERE id = 'c1'`)).toThrow(
      /CHECK/,
    );
    // Lessons of an unknown module are rejected (FK as in the DO's SQLite).
    expect(() =>
      db.exec(
        `INSERT INTO course_lessons (id, module_id, title, created_at, updated_at) VALUES ('l2', 'ghost', 'X', 1, 1)`,
      ),
    ).toThrow(/FOREIGN KEY/);
  });
});
