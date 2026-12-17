import type { CoursePreview } from '@amable/api-types';

/**
 * Reading of `POST /courses/{id}/preview-as`: why a contact does not see a
 * lesson (draft course or lesson, excluded by a tag, no granting tag), and how
 * much of the course and of the catalog the contact sees.
 */

export type PreviewLesson = CoursePreview['course']['modules'][number]['lessons'][number];

export type HiddenReason = 'courseDraft' | 'lessonDraft' | 'excluded' | 'notGranted';

/** Every reason the lesson is hidden (empty when the contact sees it). */
export function hiddenReasons(
  courseStatus: CoursePreview['course']['status'],
  lesson: PreviewLesson,
): HiddenReason[] {
  if (lesson.visible) return [];
  const reasons: HiddenReason[] = [];
  if (courseStatus === 'draft') reasons.push('courseDraft');
  if (lesson.status === 'draft') reasons.push('lessonDraft');
  if (lesson.access === 'excluded') reasons.push('excluded');
  if (lesson.access === 'not_granted') reasons.push('notGranted');
  return reasons;
}

export function previewSummary(preview: CoursePreview): {
  lessons: number;
  visibleLessons: number;
  catalogCourses: number;
} {
  const lessons = preview.course.modules.flatMap((module) => module.lessons);
  return {
    lessons: lessons.length,
    visibleLessons: lessons.filter((lesson) => lesson.visible).length,
    catalogCourses:
      preview.catalog.courses.length +
      preview.catalog.events.reduce((sum, event) => sum + event.courses.length, 0),
  };
}
