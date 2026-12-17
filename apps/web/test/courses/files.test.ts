import {
  COURSE_FILE_MAX_BYTES,
  COURSE_TRACK_MAX_BYTES,
  type CourseLessonFile,
} from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  defaultRole,
  fileChanges,
  trackInSlot,
  uploadProblem,
} from '../../src/features/courses/lib/files';

const lessonFile = (fields: Partial<CourseLessonFile>): CourseLessonFile => ({
  id: '01HXFILE000000000000000000',
  lesson_id: '01HXLESSON0000000000000000',
  role: 'attachment',
  locale: null,
  filename: 'notes.pdf',
  content_type: 'application/pdf',
  size: 10,
  position: 0,
  created_by: null,
  created_at: '2026-12-16T10:00:00.000Z',
  updated_at: '2026-12-16T10:00:00.000Z',
  deleted_at: null,
  ...fields,
});

describe('lesson files', () => {
  it('proposes subtitles for a single .vtt file, an attachment otherwise', () => {
    expect(defaultRole(['it.VTT'])).toBe('subtitle');
    expect(defaultRole(['notes.pdf'])).toBe('attachment');
    expect(defaultRole(['a.vtt', 'b.vtt'])).toBe('attachment');
    expect(defaultRole([])).toBe('attachment');
  });

  it('refuses before sending what the server would refuse', () => {
    const pdf = { name: 'a.pdf', size: 10 };
    const vtt = { name: 'a.vtt', size: 10 };
    expect(uploadProblem([], 'attachment')).toEqual({ kind: 'none' });
    expect(uploadProblem([pdf, { name: 'b.pdf', size: 3 }], 'attachment')).toBeNull();
    expect(uploadProblem([{ name: 'e.pdf', size: 0 }], 'attachment')).toEqual({
      kind: 'empty',
      name: 'e.pdf',
    });
    expect(
      uploadProblem([{ name: 'big.zip', size: COURSE_FILE_MAX_BYTES + 1 }], 'attachment'),
    ).toEqual({ kind: 'tooLarge', name: 'big.zip' });
    expect(
      uploadProblem([{ name: 'ok.zip', size: COURSE_FILE_MAX_BYTES }], 'attachment'),
    ).toBeNull();
    expect(uploadProblem([vtt, { name: 'b.vtt', size: 1 }], 'subtitle')).toEqual({
      kind: 'oneTrack',
    });
    expect(uploadProblem([pdf], 'chapter')).toEqual({ kind: 'notVtt', name: 'a.pdf' });
    expect(
      uploadProblem([{ name: 'a.vtt', size: COURSE_TRACK_MAX_BYTES + 1 }], 'subtitle'),
    ).toEqual({ kind: 'trackTooLarge', name: 'a.vtt' });
    expect(uploadProblem([vtt], 'subtitle')).toBeNull();
    // A .vtt can also be a plain attachment.
    expect(uploadProblem([vtt], 'attachment')).toBeNull();
  });

  it('finds the live track of the same role and language a new one would replace', () => {
    const files = [
      lessonFile({ id: 'S-BASE', role: 'subtitle', locale: null, filename: 'it.vtt' }),
      lessonFile({ id: 'S-EN', role: 'subtitle', locale: 'en', filename: 'en.vtt' }),
      lessonFile({
        id: 'C-OLD',
        role: 'chapter',
        locale: null,
        deleted_at: '2026-12-16T11:00:00.000Z',
      }),
      lessonFile({ id: 'A', role: 'attachment' }),
    ];
    expect(trackInSlot(files, 'subtitle', null)?.id).toBe('S-BASE');
    expect(trackInSlot(files, 'subtitle', 'en')?.id).toBe('S-EN');
    expect(trackInSlot(files, 'subtitle', 'es')).toBeNull();
    expect(trackInSlot(files, 'chapter', null)).toBeNull();
    expect(trackInSlot(files, 'attachment', null)).toBeNull();
    // Editing a track does not collide with itself.
    expect(trackInSlot(files, 'subtitle', 'en', 'S-EN')).toBeNull();
  });

  it('sends only what the edit dialog changed', () => {
    const file = lessonFile({ filename: 'notes.pdf', role: 'attachment', locale: null });
    expect(fileChanges(file, { filename: 'notes.pdf', role: 'attachment', locale: null })).toEqual(
      {},
    );
    expect(
      fileChanges(file, { filename: '  slides.pdf ', role: 'attachment', locale: 'en' }),
    ).toEqual({ filename: 'slides.pdf', locale: 'en' });
    expect(fileChanges(file, { filename: '   ', role: 'subtitle', locale: null })).toEqual({
      role: 'subtitle',
    });
  });
});
