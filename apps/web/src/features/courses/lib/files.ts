import {
  COURSE_FILE_MAX_BYTES,
  COURSE_TRACK_MAX_BYTES,
  type CourseFileRole,
  type CourseLessonFile,
} from '@amable/api-types';
import type { Locale } from '@amable/i18n/client';

/**
 * Lesson files: attachments to download, and the WebVTT chapter / subtitle
 * tracks of the video (one per lesson, role and language). The server checks
 * everything again; these checks only spare a useless upload.
 */

export const isTrack = (role: CourseFileRole): boolean => role !== 'attachment';

const isVtt = (name: string): boolean => name.toLowerCase().endsWith('.vtt');

/** A single `.vtt` file is most likely subtitles; anything else an attachment. */
export function defaultRole(names: readonly string[]): CourseFileRole {
  return names.length === 1 && isVtt(names[0] ?? '') ? 'subtitle' : 'attachment';
}

export type UploadProblem =
  | { readonly kind: 'none' }
  | { readonly kind: 'oneTrack' }
  | { readonly kind: 'empty' | 'tooLarge' | 'notVtt' | 'trackTooLarge'; readonly name: string };

/** First reason not to send the chosen files with this role, or null. */
export function uploadProblem(
  files: ReadonlyArray<{ readonly name: string; readonly size: number }>,
  role: CourseFileRole,
): UploadProblem | null {
  if (files.length === 0) return { kind: 'none' };
  if (isTrack(role) && files.length > 1) return { kind: 'oneTrack' };
  for (const file of files) {
    if (file.size === 0) return { kind: 'empty', name: file.name };
    if (file.size > COURSE_FILE_MAX_BYTES) return { kind: 'tooLarge', name: file.name };
    if (isTrack(role) && !isVtt(file.name)) return { kind: 'notVtt', name: file.name };
    if (isTrack(role) && file.size > COURSE_TRACK_MAX_BYTES)
      return { kind: 'trackTooLarge', name: file.name };
  }
  return null;
}

/** The live track a new one with this role and language would replace (or a change would collide with). */
export function trackInSlot(
  files: readonly CourseLessonFile[],
  role: CourseFileRole,
  locale: Locale | null,
  exceptId?: string,
): CourseLessonFile | null {
  if (!isTrack(role)) return null;
  return (
    files.find(
      (file) =>
        file.deleted_at === null &&
        file.id !== exceptId &&
        file.role === role &&
        file.locale === locale,
    ) ?? null
  );
}

/** PATCH body of the edit dialog: only what changed (a blank name keeps the current one). */
export function fileChanges(
  file: Pick<CourseLessonFile, 'filename' | 'role' | 'locale'>,
  next: { filename: string; role: CourseFileRole; locale: Locale | null },
): { filename?: string; role?: CourseFileRole; locale?: Locale | null } {
  const filename = next.filename.trim();
  return {
    ...(filename !== '' && filename !== file.filename ? { filename } : {}),
    ...(next.role === file.role ? {} : { role: next.role }),
    ...(next.locale === file.locale ? {} : { locale: next.locale }),
  };
}
