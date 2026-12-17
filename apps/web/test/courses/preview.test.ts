import type { CoursePreview } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  hiddenReasons,
  previewSummary,
  type PreviewLesson,
} from '../../src/features/courses/lib/preview';

const lesson = (fields: Partial<PreviewLesson>): PreviewLesson => ({
  id: '01HXLESSON0000000000000000',
  title: 'Lesson',
  status: 'published',
  access: 'open',
  visible: true,
  ...fields,
});

describe('preview as a contact', () => {
  it('gives no reason for a visible lesson', () => {
    expect(hiddenReasons('published', lesson({}))).toEqual([]);
    expect(hiddenReasons('published', lesson({ access: 'granted' }))).toEqual([]);
  });

  it('names every reason a lesson is hidden', () => {
    expect(hiddenReasons('draft', lesson({ visible: false }))).toEqual(['courseDraft']);
    expect(
      hiddenReasons(
        'published',
        lesson({ status: 'draft', access: 'not_granted', visible: false }),
      ),
    ).toEqual(['lessonDraft', 'notGranted']);
    expect(
      hiddenReasons('draft', lesson({ status: 'draft', access: 'excluded', visible: false })),
    ).toEqual(['courseDraft', 'lessonDraft', 'excluded']);
    expect(hiddenReasons('published', lesson({ access: 'excluded', visible: false }))).toEqual([
      'excluded',
    ]);
  });

  it('counts the lessons seen and the courses of the catalog', () => {
    const preview: CoursePreview = {
      contact_id: '01HXCONTACT000000000000000',
      catalog: {
        events: [
          {
            id: 'E1',
            title: 'E1',
            courses: [
              { id: 'C1', title: 'C1' },
              { id: 'C2', title: 'C2' },
            ],
          },
          { id: 'E2', title: 'E2', courses: [] },
        ],
        courses: [{ id: 'C3', title: 'C3' }],
      },
      course: {
        id: 'C1',
        title: 'C1',
        status: 'published',
        visible: true,
        modules: [
          {
            id: 'M1',
            title: 'M1',
            visible: true,
            lessons: [lesson({}), lesson({ visible: false })],
          },
          { id: 'M2', title: 'M2', visible: false, lessons: [] },
        ],
      },
    };
    expect(previewSummary(preview)).toEqual({ lessons: 2, visibleLessons: 1, catalogCourses: 3 });
  });
});
