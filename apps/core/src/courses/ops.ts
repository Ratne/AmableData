import type { CrmContext } from '../crm/context';
import * as content from './content';
import * as files from './files';
import * as portalContent from './portal/content';
import { closePortalDomain, portalDataOf } from './portal/gdpr';
import * as portal from './portal/identity';
import { portalComplete, portalProgress } from './portal/progress';
import { runCourseRecalc } from './progress';
import { getPortalSettings, updatePortalSettings } from './portal/settings';
import { contactCourses, courseReport, listCourseStudents } from './stats';
import { listTrash } from './trash';
import * as videos from './videos';
import { lessonAccess, lessonAudience, previewAs } from './visibility';

/**
 * Courses operations of the TenantDb (merged into `crmOps`). Synchronous, one
 * transaction per call: attachments and videos on R2 are handled around them.
 */
export const coursesOps = {
  // events
  'courses.events.list': content.listEvents,
  'courses.events.get': content.getEvent,
  'courses.events.create': content.createEvent,
  'courses.events.update': content.updateEvent,
  'courses.events.delete': content.deleteEvent,
  'courses.events.restore': content.restoreEvent,
  'courses.events.reorder': content.reorderEvents,
  // courses
  'courses.list': content.listCourses,
  'courses.get': content.getCourse,
  'courses.create': content.createCourse,
  'courses.update': content.updateCourse,
  'courses.delete': content.deleteCourse,
  'courses.restore': content.restoreCourse,
  'courses.duplicate': content.duplicateCourse,
  'courses.publish': content.publishCourse,
  'courses.unpublish': content.unpublishCourse,
  'courses.reorder': content.reorderCourses,
  'courses.outline': content.courseOutline,
  'courses.trash.list': listTrash,
  // modules
  'courses.modules.get': content.getModule,
  'courses.modules.create': content.createModule,
  'courses.modules.update': content.updateModule,
  'courses.modules.delete': content.deleteModule,
  'courses.modules.restore': content.restoreModule,
  'courses.modules.reorder': content.reorderModules,
  // lessons
  'courses.lessons.get': content.getLesson,
  'courses.lessons.create': content.createLesson,
  'courses.lessons.update': content.updateLesson,
  'courses.lessons.delete': content.deleteLesson,
  'courses.lessons.restore': content.restoreLesson,
  'courses.lessons.publish': content.publishLesson,
  'courses.lessons.unpublish': content.unpublishLesson,
  'courses.lessons.reorder': content.reorderLessons,
  // lesson files (bytes on R2, handled by the REST layer)
  'courses.files.list': files.listFiles,
  'courses.files.get': files.getFile,
  'courses.files.byId': files.fileById,
  'courses.files.create': files.createFile,
  'courses.files.update': files.updateFile,
  'courses.files.delete': files.deleteFile,
  'courses.files.restore': files.restoreFile,
  // lesson videos (bytes on R2, processing by ./transcode)
  'courses.videos.get': videos.getVideo,
  'courses.videos.createUpload': videos.createVideoUpload,
  'courses.videos.uploaded': videos.videoUploaded,
  'courses.videos.abortUpload': videos.abortVideoUpload,
  'courses.videos.importProgress': videos.videoImportProgress,
  'courses.videos.delete': videos.deleteVideo,
  'courses.videos.retry': videos.retryVideo,
  'courses.videos.retranscode': videos.retranscodeVideo,
  'courses.videos.start': videos.startVideoJob,
  'courses.videos.fence': videos.fenceVideoJob,
  'courses.videos.reserveFile': videos.reserveVideoFile,
  'courses.videos.heartbeat': videos.heartbeatVideoJob,
  'courses.videos.complete': videos.completeVideoJob,
  'courses.videos.fail': videos.failVideoJob,
  // translations
  'courses.translations.put': content.putTranslation,
  'courses.translations.delete': content.deleteTranslation,
  // access (read only)
  'courses.lessons.access': lessonAccess,
  'courses.previewAs': previewAs,
  // statistics (read only: students of a course, per-lesson report, progress of a contact)
  'courses.students.list': listCourseStudents,
  'courses.report': courseReport,
  'courses.contactProgress': contactCourses,
  // contacts who can see a lesson, page by page (automation engine, `lesson_published`)
  'courses.lessonAudience': lessonAudience,
  // student counters rebuilt in batches (TenantDb alarm, L5)
  'courses.recalc.run': (ctx: CrmContext, input: { limit: number }) =>
    runCourseRecalc(ctx.db, input.limit, ctx.now()),
  // student portal (./portal: identity and sessions; hashing, limits and emails in the worker)
  'portal.settings.get': getPortalSettings,
  'portal.settings.update': updatePortalSettings,
  'portal.link.issue': portal.issuePortalLink,
  'portal.link.consume': portal.consumePortalLink,
  'portal.password.lookup': portal.portalPasswordLookup,
  'portal.password.login': portal.startPortalPasswordSession,
  'portal.password.state': portal.portalPasswordState,
  'portal.password.set': portal.setPortalPassword,
  'portal.session.validate': portal.validatePortalSession,
  'portal.session.logout': portal.logoutPortalSession,
  'portal.me.locale': portal.setPortalLocale,
  'portal.contact.get': portal.contactPortal,
  'portal.contact.revokeSessions': portal.revokeContactPortalSessions,
  'portal.contact.resetIdentity': portal.resetPortalIdentity,
  'portal.contact.export': portalDataOf,
  'portal.domainRemoved': closePortalDomain,
  // student portal contents (./portal/content: session checked inside every op)
  'portal.config': portalContent.portalConfig,
  'portal.me': portalContent.portalMe,
  'portal.catalog': portalContent.portalCatalog,
  'portal.course': portalContent.portalCourse,
  'portal.lesson': portalContent.portalLesson,
  'portal.file': portalContent.portalFile,
  // student progress (./portal/progress: session and lesson chain checked inside)
  'portal.progress': portalProgress,
  'portal.complete': portalComplete,
} satisfies Record<string, (ctx: CrmContext, input: never) => unknown>;

/** Ops that can queue a rebuild of student counters: the TenantDb arms its alarm after them. */
export function queuesCourseRecalc(op: string): boolean {
  return (
    op === 'courses.delete' ||
    op === 'courses.restore' ||
    op === 'courses.events.delete' ||
    op === 'courses.events.restore'
  );
}
