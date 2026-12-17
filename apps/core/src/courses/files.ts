import {
  COURSE_FILE_ROLES,
  type CourseFileRole,
  type CourseLessonFile,
  type ListCourseLessonFilesQuery,
  type PageWithTotal,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { CrmError, invalid, notFound } from '../crm/errors';
import { paginate } from '../crm/util';
import { trashCutoff } from '../pages/media';
import { countIf, nextPosition, positionCursor } from './content';
import { assertLocale, iso, liveRow } from './model';

/**
 * Lesson files in the TenantDb: attachments and the WebVTT chapter / subtitle
 * tracks of the lesson video. The bytes live on R2 under
 * `tenants/<tid>/courses/files/` (never public); the REST layer uploads,
 * checks and serves them, these ops keep the rows. A track slot (lesson, role,
 * locale) holds at most one live file (unique index of migration 0040).
 */

interface FileRow {
  id: string;
  lesson_id: string;
  role: CourseFileRole;
  locale: string | null;
  r2_key: string;
  filename: string;
  content_type: string;
  size: number;
  position: number;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

/** A file with its storage key (REST layer only, never in responses). */
export type CourseFileRecord = CourseLessonFile & { r2_key: string };

const TRACK_ROLES: readonly CourseFileRole[] = ['chapter', 'subtitle'];

export function isTrackRole(role: CourseFileRole): boolean {
  return TRACK_ROLES.includes(role);
}

function assertRole(role: string): asserts role is CourseFileRole {
  if (!(COURSE_FILE_ROLES as readonly string[]).includes(role))
    throw invalid('role', `unknown role ${role}`);
}

function recordOf(row: FileRow): CourseFileRecord {
  const locale = row.locale;
  if (locale !== null) assertLocale(locale);
  return {
    id: row.id,
    lesson_id: row.lesson_id,
    role: row.role,
    locale,
    r2_key: row.r2_key,
    filename: row.filename,
    content_type: row.content_type,
    size: row.size,
    position: row.position,
    created_by: row.created_by,
    created_at: iso(row.created_at) ?? '',
    updated_at: iso(row.updated_at) ?? '',
    deleted_at: iso(row.deleted_at),
  };
}

function fileOut(row: FileRow): CourseLessonFile {
  const { r2_key: _key, ...file } = recordOf(row);
  return file;
}

function anyFile(ctx: CrmContext, id: string): FileRow {
  const row = ctx.db.all<FileRow>(`SELECT * FROM course_lesson_files WHERE id = ?`, id)[0];
  if (row === undefined) throw notFound('course lesson file', id);
  return row;
}

function liveFile(ctx: CrmContext, id: string): FileRow {
  const row = anyFile(ctx, id);
  if (row.deleted_at !== null) throw notFound('course lesson file', id);
  return row;
}

/** Live track in the slot (lesson, role, locale) other than `exceptId`. */
function trackInSlot(
  ctx: CrmContext,
  slot: { lesson_id: string; role: CourseFileRole; locale: string | null },
  exceptId: string | null,
): string | null {
  if (!isTrackRole(slot.role)) return null;
  return (
    ctx.db.all<{ id: string }>(
      `SELECT id FROM course_lesson_files
       WHERE lesson_id = ? AND role = ? AND COALESCE(locale, '') = COALESCE(?, '') AND deleted_at IS NULL
         AND id IS NOT ?`,
      slot.lesson_id,
      slot.role,
      slot.locale,
      exceptId,
    )[0]?.id ?? null
  );
}

function slotTaken(role: CourseFileRole): CrmError {
  return new CrmError('conflict', `the lesson already has a ${role} track in this language`, [
    { path: 'locale', message: 'track_exists' },
  ]);
}

export function listFiles(
  ctx: CrmContext,
  input: ListCourseLessonFilesQuery & { lesson_id: string },
): PageWithTotal<CourseLessonFile> {
  const lesson = ctx.db.all<{ id: string }>(
    `SELECT id FROM course_lessons WHERE id = ?`,
    input.lesson_id,
  )[0];
  if (lesson === undefined) throw notFound('course lesson', input.lesson_id);
  const after = positionCursor(input.cursor);
  const filter = `lesson_id = ? AND (? = 1 OR deleted_at IS NULL)`;
  const filterParams = [input.lesson_id, input.include_deleted === 'true' ? 1 : 0];
  const rows = ctx.db.all<FileRow>(
    `SELECT * FROM course_lesson_files
     WHERE ${filter} AND (? IS NULL OR position > ? OR (position = ? AND id > ?))
     ORDER BY position, id LIMIT ?`,
    ...filterParams,
    after?.position ?? null,
    after?.position ?? null,
    after?.position ?? null,
    after?.id ?? null,
    input.limit + 1,
  );
  const page = paginate(rows, input.limit, (row) => ({ v: row.position, id: row.id }));
  return {
    data: page.rows.map(fileOut),
    next_cursor: page.nextCursor,
    total: countIf(ctx, input.include_total, `course_lesson_files WHERE ${filter}`, filterParams),
  };
}

/** The file with its storage key, also in the trash (admin preview); 404 when unknown. */
export function getFile(ctx: CrmContext, input: { id: string }): CourseFileRecord {
  return recordOf(anyFile(ctx, input.id));
}

/** The file of a finished upload, if it was already recorded (retry after a lost response). */
export function fileById(ctx: CrmContext, input: { id: string }): CourseFileRecord | null {
  const row = ctx.db.all<FileRow>(`SELECT * FROM course_lesson_files WHERE id = ?`, input.id)[0];
  return row === undefined ? null : recordOf(row);
}

/**
 * Records an uploaded file, last among the lesson files. A track replaces the
 * live one of its slot: the old file goes to the trash in the same transaction.
 */
export function createFile(
  ctx: CrmContext,
  input: {
    id: string;
    lesson_id: string;
    r2_key: string;
    filename: string;
    content_type: string;
    size: number;
    role: string;
    locale: string | null;
  },
): CourseLessonFile & { replaced_id: string | null } {
  liveRow(ctx, 'lesson', input.lesson_id);
  const role = input.role;
  assertRole(role);
  if (input.locale !== null) assertLocale(input.locale);
  const now = ctx.now();
  const replaced = trackInSlot(
    ctx,
    { lesson_id: input.lesson_id, role, locale: input.locale },
    null,
  );
  if (replaced !== null) {
    ctx.db.run(
      `UPDATE course_lesson_files SET deleted_at = ?, updated_at = ? WHERE id = ?`,
      now,
      now,
      replaced,
    );
  }
  ctx.db.run(
    `INSERT INTO course_lesson_files (id, lesson_id, role, locale, r2_key, filename, content_type, size, position,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    input.lesson_id,
    role,
    input.locale,
    input.r2_key,
    input.filename,
    input.content_type,
    input.size,
    nextPosition(ctx, 'course_lesson_files', { column: 'lesson_id', value: input.lesson_id }),
    ctx.actor.id,
    now,
    now,
  );
  return { ...fileOut(anyFile(ctx, input.id)), replaced_id: replaced };
}

/**
 * Rename, move between roles and locales, set the position. `content_type`
 * comes from the REST layer, which checks the bytes when the role changes
 * between attachment and track. A taken track slot is a 409 (nothing is
 * replaced implicitly here).
 */
export function updateFile(
  ctx: CrmContext,
  input: {
    id: string;
    data: {
      filename?: string;
      role?: string;
      locale?: string | null;
      position?: number;
      content_type?: string;
    };
  },
): CourseLessonFile {
  const row = liveFile(ctx, input.id);
  liveRow(ctx, 'lesson', row.lesson_id);
  const d = input.data;
  const role = d.role ?? row.role;
  assertRole(role);
  const locale = d.locale === undefined ? row.locale : d.locale;
  if (locale !== null) assertLocale(locale);
  if (isTrackRole(role) !== isTrackRole(row.role) && d.content_type === undefined) {
    throw invalid('role', 'the file type must be checked again for this role');
  }
  if (trackInSlot(ctx, { lesson_id: row.lesson_id, role, locale }, row.id) !== null)
    throw slotTaken(role);
  ctx.db.run(
    `UPDATE course_lesson_files SET filename = ?, role = ?, locale = ?, position = ?, content_type = ?, updated_at = ?
     WHERE id = ?`,
    d.filename ?? row.filename,
    role,
    locale,
    d.position ?? row.position,
    d.content_type ?? row.content_type,
    ctx.now(),
    row.id,
  );
  return fileOut(anyFile(ctx, row.id));
}

export function deleteFile(ctx: CrmContext, input: { id: string }): { id: string; deleted: true } {
  const row = liveFile(ctx, input.id);
  const now = ctx.now();
  ctx.db.run(
    `UPDATE course_lesson_files SET deleted_at = ?, updated_at = ? WHERE id = ?`,
    now,
    now,
    row.id,
  );
  return { id: row.id, deleted: true };
}

/**
 * Brings a file back from the trash, last among the lesson files. Its lesson
 * must be live and its track slot free (409); past the 30 days it is gone.
 */
export function restoreFile(ctx: CrmContext, input: { id: string }): CourseLessonFile {
  const row = anyFile(ctx, input.id);
  if (row.deleted_at === null) return fileOut(row);
  const now = ctx.now();
  if (row.deleted_at < trashCutoff(now)) throw notFound('course lesson file', row.id);
  const lesson = ctx.db.all<{ deleted_at: number | null }>(
    `SELECT deleted_at FROM course_lessons WHERE id = ?`,
    row.lesson_id,
  )[0];
  if (lesson?.deleted_at !== null) {
    throw new CrmError('conflict', `restore the lesson ${row.lesson_id} first`, [
      { path: 'lesson_id', message: 'parent_deleted' },
    ]);
  }
  if (trackInSlot(ctx, row, row.id) !== null) throw slotTaken(row.role);
  ctx.db.run(
    `UPDATE course_lesson_files SET deleted_at = NULL, position = ?, updated_at = ? WHERE id = ?`,
    nextPosition(ctx, 'course_lesson_files', { column: 'lesson_id', value: row.lesson_id }),
    now,
    row.id,
  );
  return fileOut(anyFile(ctx, row.id));
}
