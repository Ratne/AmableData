import type { Migration } from '../types';

/**
 * Courses module, content schema (plan: corsi M0).
 *
 * - `course_events` → `courses` → `course_modules` → `course_lessons`: the
 *   content hierarchy, ordered by `position` and reorderable. Events are plain
 *   containers above courses (no dates); `event_id` is nullable so a course can
 *   live outside any event. Courses and lessons have a draft/published status;
 *   students only ever see published ones.
 * - `course_lesson_files`: lesson attachments on R2 (bucket FILES, keys under
 *   `tenants/<tid>/courses/`), with a role: plain attachment, chapter or
 *   subtitle track (VTT). `locale` NULL means the course base language; at most
 *   one live chapter/subtitle track per lesson and locale.
 * - `course_access_tags`: access rules per entity against CRM tags
 *   (`crm_tags`). `include` grants, `exclude` always wins and inherits down the
 *   hierarchy; `tag_match_mode` on each entity says whether include tags match
 *   any or all. One row per (entity, tag): a tag either grants or excludes.
 *   Deleted tags fail closed: a level with include rows stays restricted even
 *   when its tags are deleted; exclude rows on deleted tags are ignored
 *   (`apps/core/src/courses/access.ts`).
 * - `course_translations`: optional per-locale overrides of title /
 *   description / content; missing fields fall back to the entity's base text.
 *   `courses.locale` only labels the language that base text is written in.
 *
 * `image_file` holds a `media_files.file` name (served via `/m/<slug>/…`); a
 * purged media file leaves it dangling and the UI falls back to no image.
 *
 * Enum-like TEXT columns that may grow (status, role, entity_kind) carry no
 * CHECK on purpose: SQLite CHECKs cannot be extended additively, so the app
 * layer validates them. CHECKs stay only on stable two-value fields.
 *
 * Video, progress and portal-session tables arrive with their milestones
 * (M3-M5) in later additive migrations.
 *
 * ULID ids, epoch-ms timestamps, JSON in TEXT, soft delete via `deleted_at`.
 */
export const t0040Courses: Migration = {
  id: 40,
  name: 'courses',
  statements: [
    `CREATE TABLE course_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      image_file TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      tag_match_mode TEXT NOT NULL DEFAULT 'any' CHECK (tag_match_mode IN ('any', 'all')),
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE INDEX course_events_position ON course_events (position) WHERE deleted_at IS NULL`,

    `CREATE TABLE courses (
      id TEXT PRIMARY KEY,
      event_id TEXT REFERENCES course_events (id),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      image_file TEXT,
      locale TEXT NOT NULL DEFAULT 'en',
      status TEXT NOT NULL DEFAULT 'draft',
      position INTEGER NOT NULL DEFAULT 0,
      tag_match_mode TEXT NOT NULL DEFAULT 'any' CHECK (tag_match_mode IN ('any', 'all')),
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE INDEX courses_event ON courses (event_id, position) WHERE deleted_at IS NULL`,
    `CREATE INDEX courses_status ON courses (status, position) WHERE deleted_at IS NULL`,

    `CREATE TABLE course_modules (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES courses (id),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0,
      lessons_desc INTEGER NOT NULL DEFAULT 0 CHECK (lessons_desc IN (0, 1)),
      tag_match_mode TEXT NOT NULL DEFAULT 'any' CHECK (tag_match_mode IN ('any', 'all')),
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE INDEX course_modules_course ON course_modules (course_id, position) WHERE deleted_at IS NULL`,

    `CREATE TABLE course_lessons (
      id TEXT PRIMARY KEY,
      module_id TEXT NOT NULL REFERENCES course_modules (id),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      content TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      position INTEGER NOT NULL DEFAULT 0,
      tag_match_mode TEXT NOT NULL DEFAULT 'any' CHECK (tag_match_mode IN ('any', 'all')),
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE INDEX course_lessons_module ON course_lessons (module_id, position) WHERE deleted_at IS NULL`,

    `CREATE TABLE course_lesson_files (
      id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL REFERENCES course_lessons (id),
      role TEXT NOT NULL DEFAULT 'attachment',
      locale TEXT,
      r2_key TEXT NOT NULL,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE INDEX course_lesson_files_lesson ON course_lesson_files (lesson_id, role, position) WHERE deleted_at IS NULL`,
    `CREATE UNIQUE INDEX course_lesson_files_track ON course_lesson_files (lesson_id, role, COALESCE(locale, ''))
      WHERE role IN ('chapter', 'subtitle') AND deleted_at IS NULL`,

    `CREATE TABLE course_access_tags (
      entity_kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      tag_id TEXT NOT NULL REFERENCES crm_tags (id),
      mode TEXT NOT NULL CHECK (mode IN ('include', 'exclude')),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (entity_kind, entity_id, tag_id)
    ) WITHOUT ROWID`,
    `CREATE INDEX course_access_tags_tag ON course_access_tags (tag_id, entity_kind, entity_id, mode)`,

    `CREATE TABLE course_translations (
      entity_kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      locale TEXT NOT NULL,
      title TEXT,
      description TEXT,
      content TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (entity_kind, entity_id, locale)
    )`,
  ],
};
