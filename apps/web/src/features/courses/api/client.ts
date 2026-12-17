import type {
  CompleteCourseFileUploadInput,
  ContactCourses,
  ContactPortal,
  Course,
  CourseDetail,
  CourseEntityKind,
  CourseEvent,
  CourseEventDetail,
  CourseFileUpload,
  CourseLessonDetail,
  CourseLessonFile,
  CourseModuleDetail,
  CourseOutline,
  CoursePreview,
  CourseReport,
  CourseStudentsFilter,
  CourseStudentsPage,
  CourseTranslation,
  CourseTrashItem,
  CourseVideoDetail,
  CourseVideoPart,
  CourseVideoUpload,
  CreateCourseEventInput,
  CreateCourseInput,
  CreateCourseLessonInput,
  CreateCourseModuleInput,
  ListCourseEventsQuery,
  ListCoursesQuery,
  ListCourseTrashQuery,
  MediaFile,
  MediaPart,
  Page,
  PageWithTotal,
  PortalSettings,
  PortalStatus,
  PutCourseTranslationInput,
  UpdateCourseEventInput,
  UpdateCourseInput,
  UpdateCourseLessonFileInput,
  UpdateCourseLessonInput,
  UpdateCourseModuleInput,
  UpdatePortalSettingsInput,
} from '@amable/api-types';
import type { Locale } from '@amable/i18n/client';
import { buildQuery, tenantRest } from '../../../lib/tenant-api';
import type { PartUploader } from '../../landing/lib/upload-file';

/**
 * Typed client of the courses REST v2 surface (`/api/v2/t/{slug}`): events,
 * courses, modules, lessons, lesson files, lesson videos and translations.
 */

type ListEvents = Partial<Omit<ListCourseEventsQuery, 'limit'>> & { limit?: number };
type ListCourses = Partial<Omit<ListCoursesQuery, 'limit'>> & { limit?: number };
type ListTrash = Partial<Omit<ListCourseTrashQuery, 'limit'>> & { limit?: number };
type ListFiles = { limit?: number; cursor?: string | undefined; include_total?: 'true' };
type ListStudents = Partial<CourseStudentsFilter> & {
  limit?: number;
  cursor?: string | undefined;
  include_total?: 'true';
};

export function coursesClient(slug: string) {
  const { base, call, get, post, patch, put, del } = tenantRest(slug, { idempotent: false });
  const id = encodeURIComponent;
  const uploads = (lessonId: string, upload?: CourseFileUpload) =>
    `/courseLessons/${id(lessonId)}/files/uploads${upload === undefined ? '' : `/${id(upload.upload)}`}`;
  const order = (path: string, ids: readonly string[]) => put<{ ids: string[] }>(path, { ids });
  const video = (videoId: string) => `/courseVideos/${id(videoId)}`;

  return {
    events: {
      list: (query: ListEvents = {}) => get<PageWithTotal<CourseEvent>>('/courseEvents', query),
      get: (eventId: string) => get<CourseEventDetail>(`/courseEvents/${id(eventId)}`),
      create: (input: CreateCourseEventInput) => post<CourseEventDetail>('/courseEvents', input),
      update: (eventId: string, input: UpdateCourseEventInput) =>
        patch<CourseEventDetail>(`/courseEvents/${id(eventId)}`, input),
      remove: (eventId: string) => del(`/courseEvents/${id(eventId)}`),
      restore: (eventId: string) => post<CourseEventDetail>(`/courseEvents/${id(eventId)}/restore`),
      order: (ids: readonly string[]) => order('/courseEvents/order', ids),
      /** Courses of an event, or (`null`) the courses outside any event. */
      coursesOrder: (eventId: string | null, ids: readonly string[]) =>
        order(
          eventId === null ? '/courses/order' : `/courseEvents/${id(eventId)}/courses/order`,
          ids,
        ),
    },
    courses: {
      list: (query: ListCourses = {}) => get<PageWithTotal<Course>>('/courses', query),
      get: (courseId: string) => get<CourseDetail>(`/courses/${id(courseId)}`),
      /** `includeDeleted`: also the modules and lessons in the trash. */
      outline: (courseId: string, includeDeleted = false) =>
        get<CourseOutline>(
          `/courses/${id(courseId)}/outline`,
          includeDeleted ? { include_deleted: 'true' } : undefined,
        ),
      create: (input: CreateCourseInput) => post<CourseDetail>('/courses', input),
      update: (courseId: string, input: UpdateCourseInput) =>
        patch<CourseDetail>(`/courses/${id(courseId)}`, input),
      remove: (courseId: string) => del(`/courses/${id(courseId)}`),
      restore: (courseId: string) => post<CourseDetail>(`/courses/${id(courseId)}/restore`),
      duplicate: (courseId: string, title?: string) =>
        post<CourseDetail>(
          `/courses/${id(courseId)}/duplicate`,
          title === undefined ? {} : { title },
        ),
      publish: (courseId: string) => post<CourseDetail>(`/courses/${id(courseId)}/publish`),
      unpublish: (courseId: string) => post<CourseDetail>(`/courses/${id(courseId)}/unpublish`),
      modulesOrder: (courseId: string, ids: readonly string[]) =>
        order(`/courses/${id(courseId)}/modules/order`, ids),
      /** What a contact would see (read only, audited). */
      previewAs: (courseId: string, contactId: string) =>
        post<CoursePreview>(`/courses/${id(courseId)}/preview-as`, { contact_id: contactId }),
    },
    /** The trash, newest first: events and courses, or (`course_id`) modules and lessons of a course. */
    trash: {
      list: (query: ListTrash = {}) => get<PageWithTotal<CourseTrashItem>>('/courseTrash', query),
    },
    modules: {
      create: (input: CreateCourseModuleInput) => post<CourseModuleDetail>('/courseModules', input),
      get: (moduleId: string) => get<CourseModuleDetail>(`/courseModules/${id(moduleId)}`),
      update: (moduleId: string, input: UpdateCourseModuleInput) =>
        patch<CourseModuleDetail>(`/courseModules/${id(moduleId)}`, input),
      remove: (moduleId: string) => del(`/courseModules/${id(moduleId)}`),
      restore: (moduleId: string) =>
        post<CourseModuleDetail>(`/courseModules/${id(moduleId)}/restore`),
      lessonsOrder: (moduleId: string, ids: readonly string[]) =>
        order(`/courseModules/${id(moduleId)}/lessons/order`, ids),
    },
    lessons: {
      create: (input: CreateCourseLessonInput) => post<CourseLessonDetail>('/courseLessons', input),
      get: (lessonId: string) => get<CourseLessonDetail>(`/courseLessons/${id(lessonId)}`),
      update: (lessonId: string, input: UpdateCourseLessonInput) =>
        patch<CourseLessonDetail>(`/courseLessons/${id(lessonId)}`, input),
      remove: (lessonId: string) => del(`/courseLessons/${id(lessonId)}`),
      restore: (lessonId: string) =>
        post<CourseLessonDetail>(`/courseLessons/${id(lessonId)}/restore`),
      publish: (lessonId: string) =>
        post<CourseLessonDetail>(`/courseLessons/${id(lessonId)}/publish`),
      unpublish: (lessonId: string) =>
        post<CourseLessonDetail>(`/courseLessons/${id(lessonId)}/unpublish`),
    },
    /** Lesson files, sent in parts with the media library protocol (see `uploadFile`). */
    files: {
      list: (lessonId: string, query: ListFiles = {}) =>
        get<PageWithTotal<CourseLessonFile>>(`/courseLessons/${id(lessonId)}/files`, query),
      startUpload: (lessonId: string, input: { filename: string; size: number }) =>
        post<CourseFileUpload>(uploads(lessonId), input),
      sendPart: (
        lessonId: string,
        upload: CourseFileUpload,
        part: number,
        chunk: Blob,
        signal: AbortSignal,
      ) =>
        call<MediaPart>(`${uploads(lessonId, upload)}/parts/${String(part)}`, {
          method: 'PUT',
          query: { upload_id: upload.upload_id },
          raw: chunk,
          contentType: 'application/octet-stream',
          signal,
        }),
      completeUpload: (
        lessonId: string,
        upload: CourseFileUpload,
        input: Omit<CompleteCourseFileUploadInput, 'upload_id'>,
      ) =>
        post<CourseLessonFile>(`${uploads(lessonId, upload)}/complete`, {
          upload_id: upload.upload_id,
          ...input,
        }),
      cancelUpload: (lessonId: string, upload: CourseFileUpload) =>
        call<unknown>(uploads(lessonId, upload), {
          method: 'DELETE',
          query: { upload_id: upload.upload_id },
        }),
      update: (fileId: string, input: UpdateCourseLessonFileInput) =>
        patch<CourseLessonFile>(`/courseLessonFiles/${id(fileId)}`, input),
      remove: (fileId: string) => del(`/courseLessonFiles/${id(fileId)}`),
      restore: (fileId: string) =>
        post<CourseLessonFile>(`/courseLessonFiles/${id(fileId)}/restore`),
      /** Same-origin download (the session cookie authenticates it). */
      contentUrl: (fileId: string) => `${base}/courseLessonFiles/${id(fileId)}/content`,
    },
    /** Lesson videos: one per lesson language, sent in parts, then processed into HLS renditions. */
    videos: {
      get: (videoId: string) => get<CourseVideoDetail>(video(videoId)),
      /** The multipart protocol of a lesson language (`null`: the course language) for `uploadFile`. */
      uploader: (
        lessonId: string,
        locale: Locale | null,
      ): PartUploader<CourseVideoUpload, CourseVideoDetail> => ({
        startUpload: (input) =>
          post<CourseVideoUpload>(`/courseLessons/${id(lessonId)}/video/uploads`, {
            ...input,
            locale,
          }),
        sendPart: (upload, part, chunk, signal) =>
          call<CourseVideoPart>(`${video(upload.video_id)}/uploads/parts/${String(part)}`, {
            method: 'PUT',
            query: { upload_id: upload.upload_id },
            raw: chunk,
            contentType: 'application/octet-stream',
            signal,
          }),
        completeUpload: (upload, _filename, parts) =>
          post<CourseVideoDetail>(`${video(upload.video_id)}/uploads/complete`, {
            upload_id: upload.upload_id,
            parts: [...parts],
          }),
        cancelUpload: (upload) =>
          call<unknown>(`${video(upload.video_id)}/uploads`, {
            method: 'DELETE',
            query: { upload_id: upload.upload_id },
          }),
      }),
      retry: (videoId: string) => post<CourseVideoDetail>(`${video(videoId)}/retry`),
      /** A new video from the same original; the ready one stays until it is ready. */
      retranscode: (videoId: string) => post<CourseVideoDetail>(`${video(videoId)}/retranscode`),
      remove: (videoId: string) => del(video(videoId)),
      /** Same-origin admin preview (`master.m3u8`, `poster.jpg`): the session cookie authenticates it. */
      fileUrl: (videoId: string, file: string) => `${base}${video(videoId)}/hls/${file}`,
    },
    translations: {
      /** Replaces the translation; with every field null the server removes it. */
      put: (
        kind: CourseEntityKind,
        entityId: string,
        locale: Locale,
        input: PutCourseTranslationInput,
      ) =>
        put<{ translation: CourseTranslation | null }>(
          `/courseTranslations/${kind}/${id(entityId)}/${locale}`,
          input,
        ),
      remove: (kind: CourseEntityKind, entityId: string, locale: Locale) =>
        del(`/courseTranslations/${kind}/${id(entityId)}/${locale}`),
    },
    /** Student portal: settings, where it is reachable, and the portal identity of a contact. */
    portal: {
      settings: () => get<PortalSettings>('/portal/settings'),
      /** Replaces every setting. */
      saveSettings: (input: UpdatePortalSettingsInput) =>
        put<PortalSettings>('/portal/settings', input),
      status: () => get<PortalStatus>('/portal/status'),
      contact: (contactId: string) => get<ContactPortal>(`/contacts/${id(contactId)}/portal`),
      revokeSessions: (contactId: string) =>
        post<{ revoked: number }>(`/contacts/${id(contactId)}/portal/revoke-sessions`),
      resetIdentity: (contactId: string) =>
        post<{ unlinked: boolean; revoked_sessions: number }>(
          `/contacts/${id(contactId)}/portal/reset-identity`,
        ),
    },
    /** Students of a course, the per-lesson report, the progress of one contact. */
    stats: {
      students: (courseId: string, query: ListStudents) =>
        get<CourseStudentsPage>(`/courses/${id(courseId)}/students`, query),
      /** Same-origin CSV download of the searched list, in contact order (the session cookie authenticates it). */
      studentsExportUrl: (courseId: string, q: string | undefined) =>
        `${base}/courses/${id(courseId)}/students/export${buildQuery({ q })}`,
      report: (courseId: string) => get<CourseReport>(`/courses/${id(courseId)}/report`),
      contact: (contactId: string) => get<ContactCourses>(`/contacts/${id(contactId)}/courses`),
    },
    /** One image of the media library: its public URL tells where covers are served (`…/m/<slug>/`). */
    firstImage: () => get<Page<MediaFile>>('/media', { limit: 1, type: 'image' }),
  };
}

export type CoursesClient = ReturnType<typeof coursesClient>;
