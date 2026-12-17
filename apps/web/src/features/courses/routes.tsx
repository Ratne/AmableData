import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { tenantRoute } from '../../routes/tenant';

/*
 * Courses pages under /t/$tenant, each in a lazily loaded chunk: the list of
 * courses and events (and the student portal settings), a course (contents,
 * settings, students and report) and the lesson editor.
 */

export type CoursesTab = 'courses' | 'events' | 'portal' | 'trash';
export type CourseTab = 'contents' | 'settings' | 'students' | 'report';
type CourseSearchTab = Exclude<CourseTab, 'contents'>;

const coursesRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'courses',
  validateSearch: (search: Record<string, unknown>): { tab?: 'events' | 'portal' | 'trash' } =>
    search['tab'] === 'events' || search['tab'] === 'portal' || search['tab'] === 'trash'
      ? { tab: search['tab'] }
      : {},
  component: lazyRouteComponent(() => import('./pages/courses-home'), 'CoursesHomePage'),
});

const courseRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'courses/$courseId',
  validateSearch: (search: Record<string, unknown>): { tab?: CourseSearchTab } =>
    search['tab'] === 'settings' || search['tab'] === 'students' || search['tab'] === 'report'
      ? { tab: search['tab'] }
      : {},
  component: lazyRouteComponent(() => import('./pages/course-detail'), 'CourseDetailPage'),
});

const lessonRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'courses/$courseId/lessons/$lessonId',
  component: lazyRouteComponent(() => import('./pages/lesson-editor'), 'LessonEditorPage'),
});

export const coursesRoutes = [coursesRoute, courseRoute, lessonRoute] as const;
