import {
  COURSE_ORDER_MAX_IDS,
  type Course,
  type CourseEvent,
  type CourseLessonFile,
  type CourseStudentsFilter,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useI18n } from '../../../i18n';
import {
  apiErrorMessage,
  REFERENCE_STALE_MS,
  useApiMutation,
  useGrantedPermissions,
  useTenantMeQuery,
  type ApiErrorMessages,
  type ApiMutationOptions,
} from '../../../lib/feature-hooks';
import { TenantApiError } from '../../../lib/tenant-api';
import { tenantRoute } from '../../../routes/tenant';
import { mediaBaseOf } from '../lib/media';
import { collectPages, sameOrder } from '../lib/order';
import { isPolledStatus, VIDEO_POLL_MS } from '../lib/videos';
import { coursesClient, type CoursesClient } from './client';

/** Every courses query of a tenant lives under ['courses', slug, …]. */
export const courseKeys = {
  root: (slug: string) => ['courses', slug] as const,
  /** Every page of the courses list, whatever the filter. */
  lists: (slug: string) => ['courses', slug, 'list'] as const,
  list: (slug: string, filter: string) => ['courses', slug, 'list', filter] as const,
  events: (slug: string) => ['courses', slug, 'events'] as const,
  allEventCourses: (slug: string) => ['courses', slug, 'eventCourses'] as const,
  /** Courses of one event (`none`: outside any event), in their order. */
  eventCourses: (slug: string, eventId: string) =>
    ['courses', slug, 'eventCourses', eventId] as const,
  course: (slug: string, id: string) => ['courses', slug, 'course', id] as const,
  event: (slug: string, id: string) => ['courses', slug, 'event', id] as const,
  module: (slug: string, id: string) => ['courses', slug, 'module', id] as const,
  outline: (slug: string, id: string) => ['courses', slug, 'outline', id] as const,
  lesson: (slug: string, id: string) => ['courses', slug, 'lesson', id] as const,
  files: (slug: string, lessonId: string) => ['courses', slug, 'files', lessonId] as const,
  video: (slug: string, id: string) => ['courses', slug, 'video', id] as const,
  trash: (slug: string) => ['courses', slug, 'trash'] as const,
  mediaBase: (slug: string) => ['courses', slug, 'mediaBase'] as const,
  portalSettings: (slug: string) => ['courses', slug, 'portal', 'settings'] as const,
  portalStatus: (slug: string) => ['courses', slug, 'portal', 'status'] as const,
  /** Published courses read for the go-live checklist of the portal. */
  portalCourses: (slug: string) => ['courses', slug, 'portal', 'courses'] as const,
  contactPortal: (slug: string, contactId: string) =>
    ['courses', slug, 'portal', 'contact', contactId] as const,
  students: (slug: string, courseId: string, filter: string) =>
    ['courses', slug, 'students', courseId, filter] as const,
  report: (slug: string, courseId: string) => ['courses', slug, 'report', courseId] as const,
  contactCourses: (slug: string, contactId: string) =>
    ['courses', slug, 'contactCourses', contactId] as const,
};

export function useCourses(): { slug: string; api: CoursesClient } {
  const slug = useParams({ from: tenantRoute.id }).tenant;
  const api = useMemo(() => coursesClient(slug), [slug]);
  return { slug, api };
}

/** Permissions of the active membership; actions stay hidden until known (the server enforces them). */
export function useCoursePermissions(): {
  can: (permission: Permission) => boolean;
  ready: boolean;
  writable: boolean;
  publishable: boolean;
} {
  const { slug } = useCourses();
  const me = useTenantMeQuery(slug);
  const { can, ready } = useGrantedPermissions(me.data);
  return { can, ready, writable: can('courses:write'), publishable: can('courses:publish') };
}

export interface CourseListFilter {
  readonly event_id?: string;
  readonly status?: Course['status'];
  readonly q?: string;
}

/** Rows of a page of the admin lists (as in the CRM lists). */
export const COURSES_PAGE_SIZE = 50;

/** One page of the courses list, with the number of matching courses. */
export function useCourseList(filter: CourseListFilter, cursor: string | undefined) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: [...courseKeys.list(slug, JSON.stringify(filter)), cursor ?? ''],
    queryFn: () =>
      api.courses.list({
        ...filter,
        limit: COURSES_PAGE_SIZE,
        cursor,
        include_total: 'true',
      }),
    placeholderData: keepPreviousData,
  });
}

/** Every live event in order (reordering needs them all; at most `COURSE_ORDER_MAX_IDS`). */
export function useEvents() {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.events(slug),
    queryFn: () =>
      collectPages<CourseEvent>(
        (cursor) => api.events.list({ limit: 200, cursor }),
        COURSE_ORDER_MAX_IDS,
      ),
  });
}

/** Courses of one event in their order, or (`none`) the courses outside any event. */
export function useEventCourses(eventId: string, enabled = true) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.eventCourses(slug, eventId),
    queryFn: () =>
      collectPages<Course>(
        (cursor) => api.courses.list({ event_id: eventId, limit: 200, cursor }),
        COURSE_ORDER_MAX_IDS,
      ),
    enabled,
  });
}

export function useCourse(courseId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.course(slug, courseId),
    queryFn: () => api.courses.get(courseId),
  });
}

export function useOutline(courseId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.outline(slug, courseId),
    queryFn: () => api.courses.outline(courseId),
  });
}

/**
 * One page of the trash, newest first: the events and courses (`courseId`
 * null) or the modules and lessons of a course.
 */
export function useTrash(courseId: string | null, cursor: string | undefined) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: [...courseKeys.trash(slug), courseId ?? '', cursor ?? ''],
    queryFn: () =>
      api.trash.list({
        ...(courseId === null ? {} : { course_id: courseId }),
        limit: COURSES_PAGE_SIZE,
        cursor,
        include_total: 'true',
      }),
    placeholderData: keepPreviousData,
  });
}

/** Every live file of a lesson in their order (the video tracks, the checks of the file dialogs). */
export function useLessonFiles(lessonId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.files(slug, lessonId),
    queryFn: () =>
      collectPages<CourseLessonFile>(
        (cursor) => api.files.list(lessonId, { limit: 200, cursor }),
        COURSE_ORDER_MAX_IDS,
      ),
  });
}

/** One page of the live files of a lesson in their order (the "Allegati" list). */
export function useLessonFilesPage(lessonId: string, cursor: string | undefined) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: [...courseKeys.files(slug, lessonId), 'page', cursor ?? ''],
    queryFn: () =>
      api.files.list(lessonId, { limit: COURSES_PAGE_SIZE, cursor, include_total: 'true' }),
    placeholderData: keepPreviousData,
  });
}

/** A lesson video, read again every few seconds while it is still moving on the server. */
export function useVideo(videoId: string | null) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.video(slug, videoId ?? ''),
    queryFn: () => api.videos.get(videoId ?? ''),
    enabled: videoId !== null,
    refetchInterval: (query) => {
      const video = query.state.data;
      return video !== undefined && video.deleted_at === null && isPolledStatus(video.status)
        ? VIDEO_POLL_MS
        : false;
    },
  });
}

export function useLesson(lessonId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.lesson(slug, lessonId),
    queryFn: () => api.lessons.get(lessonId),
  });
}

/**
 * Where cover images are served (`…/m/<slug>/`), read from one image of the
 * media library; null when there is none or the member cannot list media.
 */
export function useMediaBase(): string | null {
  const { slug, api } = useCourses();
  const query = useQuery({
    queryKey: courseKeys.mediaBase(slug),
    queryFn: async () => {
      const first = (await api.firstImage()).data[0];
      return first === undefined ? null : mediaBaseOf(first.url);
    },
    staleTime: REFERENCE_STALE_MS * 10,
    retry: false,
  });
  return query.data ?? null;
}

export function usePortalSettings() {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.portalSettings(slug),
    queryFn: () => api.portal.settings(),
  });
}

export function usePortalStatus() {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.portalStatus(slug),
    queryFn: () => api.portal.status(),
  });
}

/**
 * Published courses for the checklist of the portal (whether one has a
 * published lesson). shortcut: only the first 200, enough for the checklist.
 */
export function usePortalCourses() {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.portalCourses(slug),
    queryFn: () => api.courses.list({ status: 'published', limit: 200 }),
  });
}

/** Portal account, sessions and warnings of a contact (courses:read + contacts:read). */
export function useContactPortal(contactId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.contactPortal(slug, contactId),
    queryFn: () => api.portal.contact(contactId),
  });
}

/** One page of the students of a course, server-side filtered and sorted, with their number. */
export function useCourseStudents(
  courseId: string,
  filter: CourseStudentsFilter,
  cursor: string | undefined,
) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: [...courseKeys.students(slug, courseId, JSON.stringify(filter)), cursor ?? ''],
    queryFn: () =>
      api.stats.students(courseId, {
        ...filter,
        limit: COURSES_PAGE_SIZE,
        cursor,
        include_total: 'true',
      }),
    placeholderData: keepPreviousData,
  });
}

export function useCourseReport(courseId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.report(slug, courseId),
    queryFn: () => api.stats.report(courseId),
  });
}

/** Course progress of a contact (courses:read + contacts:read). */
export function useContactCourses(contactId: string) {
  const { slug, api } = useCourses();
  return useQuery({
    queryKey: courseKeys.contactCourses(slug, contactId),
    queryFn: () => api.stats.contact(contactId),
  });
}

type Translate = ReturnType<typeof useI18n>['t'];

const COURSE_ERRORS: ApiErrorMessages = {
  forbidden: 'courses.error.forbidden',
  notFound: 'courses.error.notFound',
  conflict: 'courses.error.conflict',
  tooLarge: 'courses.error.tooLarge',
  validation: 'courses.error.validation',
};

export function errorMessage(t: Translate, error: unknown): string {
  return apiErrorMessage(t, error, COURSE_ERRORS, (e) => {
    const detail = e.details[0];
    if (detail?.message === 'parent_deleted') return t('courses.error.parentDeleted');
    if (detail?.message === 'cross_course_move') return t('courses.error.crossCourseMove');
    if (detail?.message === 'track_exists') return t('courses.files.error.trackExists');
    if (e.status === 422 && detail?.path.startsWith('access.')) return t('courses.error.accessTag');
    if (e.status === 422 && detail?.path === 'image_file') return t('courses.error.cover');
    return null;
  });
}

/** Errors of lesson files: size limits and WebVTT checks first, then the common ones. */
export function fileErrorMessage(t: Translate, error: unknown): string {
  if (error instanceof TenantApiError) {
    if (error.status === 413) return t('courses.files.error.tooLarge');
    if (error.status === 422 && error.details[0]?.path === 'role')
      return t('courses.files.error.notVtt');
  }
  return errorMessage(t, error);
}

/** Errors of lesson videos: uploads (size, type, connection) and actions on a video that moved on. */
export function videoErrorMessage(t: Translate, error: unknown): string {
  if (!(error instanceof TenantApiError)) return t('courses.video.error.network');
  if (error.status === 413) return t('courses.video.error.tooLarge');
  if (error.status === 415) return t('courses.video.error.notVideo');
  if (error.status === 409 && error.code === 'upload_not_found')
    return t('courses.video.error.uploadGone');
  if (error.status === 409) return t('courses.video.error.changed');
  return errorMessage(t, error);
}

/** `useMutation` with cache invalidation (the whole courses cache by default) and toasts. */
export function useCoursesMutation<TInput, TResult>(
  options: ApiMutationOptions<TInput, TResult>,
  describeError: (t: Translate, error: unknown) => string = errorMessage,
) {
  const { slug } = useCourses();
  return useApiMutation(options, courseKeys.root(slug), describeError);
}

/**
 * Order shown by a sortable list: the dropped order right away, the server's
 * again once the save is done (or failed, with the error toast).
 */
export function useOrderedIds(
  serverIds: readonly string[],
  save: (ids: readonly string[]) => Promise<unknown>,
): { ids: readonly string[]; reorder: (ids: string[]) => void; saving: boolean } {
  const { t } = useI18n();
  const [local, setLocal] = useState<readonly string[] | null>(null);
  const mutation = useCoursesMutation({
    mutationFn: save,
    success: t('courses.order.saved'),
    onSuccess: () => setLocal(null),
    onError: () => {
      setLocal(null);
    },
  });
  const ids = local ?? serverIds;
  const reorder = (next: string[]) => {
    if (sameOrder(next, ids)) return;
    setLocal(next);
    mutation.mutate(next);
  };
  return { ids, reorder, saving: mutation.isPending };
}

/** Dates in the member's language and time zone. */
export function useCourseDates() {
  const { formatLocale } = useI18n();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(formatLocale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return (iso: string | null | undefined) => {
      if (!iso) return '—';
      const ms = Date.parse(iso);
      return Number.isNaN(ms) ? '—' : format.format(ms);
    };
  }, [formatLocale]);
}
