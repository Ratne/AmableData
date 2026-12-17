import { COURSE_HLS_FILE_RE, type CourseStatus, type PortalSettings } from '@amable/api-types';
import { DEFAULT_LOCALE, isLocale, matchLocale, type Locale } from '@amable/i18n/locale';
import type {
  PortalCatalog,
  PortalCourseCard,
  PortalCourseDetail,
  PortalFileLink,
  PortalLessonDetail,
  PortalLessonItem,
  PortalMe,
  PortalTrack,
} from '@amable/portal';
import type { CrmContext } from '../../crm/context';
import { CrmError, notFound } from '../../crm/errors';
import { getWorkspace } from '../../workspace/settings';
import { structureVisibility, type StructureVisibility } from '../access';
import { parseContent } from '../model';
import {
  completedLessonsOf,
  lessonStatesOf,
  progressPercent,
  progressRow,
  resumeAt,
} from '../progress';
import { contactLiveTags, lessonAccess, loadTree, type Tree, type TreeRow } from '../visibility';
import { PORTAL_STEP_UP_MS, requirePortalSession, type PortalSessionInfo } from './identity';
import { contentHtml } from './render';
import { getPortalSettings } from './settings';

/**
 * What a signed-in student reads (spec §5.2-5.3), as TenantDb ops: one
 * transaction each, the session checked inside (`requirePortalSession`).
 *
 * - Catalog: the whole published tree (spec §2 rule 8); course and lesson:
 *   only their own course (`loadTree(ctx, courseId)`), which the lesson also
 *   needs for the previous/next lesson in the order shown.
 * - A course or lesson the student does not see is a 404, like one that does
 *   not exist.
 * - Texts: the translation in the student's language when it has the field,
 *   otherwise the base text. Lesson content goes out as sanitized HTML.
 * - Videos: only facts here; the worker signs the URLs (`./gateway.ts`).
 */

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Fields every student op receives from the worker. */
interface StudentInput {
  readonly token_hash: string;
  /** Accept-Language tags of the browser, by preference. */
  readonly accept_language: readonly string[];
}

const noAccess = () => new CrmError('forbidden', 'no_access');

/**
 * Language of the contents: the account choice, then the contact language,
 * then the browser, then the portal default, then the workspace language.
 */
function portalLocale(
  ctx: CrmContext,
  session: PortalSessionInfo | null,
  acceptLanguage: readonly string[],
): Locale {
  const own = session?.account.locale ?? session?.contact.locale ?? null;
  if (own !== null) return own;
  for (const tag of acceptLanguage) {
    const locale = matchLocale(tag);
    if (locale !== null) return locale;
  }
  return getPortalSettings(ctx).default_locale ?? getWorkspace(ctx).language ?? DEFAULT_LOCALE;
}

// ----------------------------------------------------------------- texts

interface Texts {
  readonly title: string;
  readonly description: string | null;
  readonly content: string | null;
}

type Translations = Map<string, Partial<Record<keyof Texts, string | null>>>;

function translationsIn(ctx: CrmContext, locale: Locale, ids: readonly string[]): Translations {
  const out: Translations = new Map();
  if (ids.length === 0) return out;
  const rows = ctx.db.all<{
    entity_kind: string;
    entity_id: string;
    title: string | null;
    description: string | null;
    content: string | null;
  }>(
    `SELECT entity_kind, entity_id, title, description, content FROM course_translations
     WHERE locale = ? AND entity_id IN (SELECT value FROM json_each(?))`,
    locale,
    JSON.stringify(ids),
  );
  for (const row of rows) out.set(`${row.entity_kind}:${row.entity_id}`, row);
  return out;
}

const blank = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value.trim() === '' ? null : value;

/** A translated field wins when it has a value; the base text otherwise. */
function textsOf(
  translations: Translations,
  kind: string,
  base: { id: string; title: string; description: string | null; content?: string | null },
): Texts {
  const tr = translations.get(`${kind}:${base.id}`);
  return {
    title: blank(tr?.title) ?? base.title,
    description: blank(tr?.description) ?? blank(base.description),
    content: tr?.content ?? base.content ?? null,
  };
}

/** Fields of the ops whose answers carry URLs. */
interface UrlInput {
  readonly tenant_slug: string;
  /** Prefix of the URLs: empty on the portal host, `/_portal/<slug>` on the dev mirror. */
  readonly url_base: string;
}

function imageUrl(input: UrlInput, file: string | null): string | null {
  return file === null || file === ''
    ? null
    : `${input.url_base}/m/${encodeURIComponent(input.tenant_slug)}/${encodeURIComponent(file)}`;
}

// --------------------------------------------------------------- videos

interface VideoRow {
  id: string;
  lesson_id: string;
  locale: string | null;
  status: string;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  hls_prefix: string | null;
  poster_file: string | null;
}

/** Video languages to try, best first: the student's, the base slot, the course language. */
function videoLocales(locale: Locale, courseLocale: string): Array<string | null> {
  return [locale, null, courseLocale];
}

function pickVideo(
  rows: readonly VideoRow[],
  locales: ReadonlyArray<string | null>,
  status: (s: string) => boolean,
): VideoRow | undefined {
  for (const locale of locales) {
    const hit = rows.find((r) => r.locale === locale && status(r.status));
    if (hit !== undefined) return hit;
  }
  return undefined;
}

const isReady = (s: string) => s === 'ready';
const isPending = (s: string) => s === 'queued' || s === 'processing';

function jobOf(row: VideoRow): string | null {
  const job = row.hls_prefix?.startsWith('hls/') === true ? row.hls_prefix.slice(4) : null;
  return job !== null && ULID_RE.test(job) ? job : null;
}

/** Facts the worker turns into signed URLs. */
export type PortalVideoFacts =
  | { readonly status: 'processing' }
  | {
      readonly status: 'ready';
      readonly id: string;
      readonly job_id: string;
      readonly duration_s: number | null;
      readonly width: number | null;
      readonly height: number | null;
      /** `poster.jpg` when the job made one. */
      readonly poster: string | null;
    };

function videoFacts(
  rows: readonly VideoRow[],
  locales: ReadonlyArray<string | null>,
): PortalVideoFacts | null {
  const ready = pickVideo(rows, locales, isReady);
  const job = ready === undefined ? null : jobOf(ready);
  if (ready !== undefined && job !== null) {
    return {
      status: 'ready',
      id: ready.id,
      job_id: job,
      duration_s: ready.duration_s,
      width: ready.width,
      height: ready.height,
      poster:
        ready.poster_file !== null && COURSE_HLS_FILE_RE.test(ready.poster_file)
          ? ready.poster_file
          : null,
    };
  }
  return pickVideo(rows, locales, isPending) === undefined ? null : { status: 'processing' };
}

function videosOf(ctx: CrmContext, lessonIds: readonly string[]): VideoRow[] {
  if (lessonIds.length === 0) return [];
  return ctx.db.all<VideoRow>(
    `SELECT id, lesson_id, locale, status, duration_s, width, height, hls_prefix, poster_file FROM course_videos
     WHERE deleted_at IS NULL AND lesson_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(lessonIds),
  );
}

/** The video `GET /portal/api/lessons/{id}` gives this student (the progress ops check ticks against it). */
export function studentLessonVideo(
  ctx: CrmContext,
  session: PortalSessionInfo,
  acceptLanguage: readonly string[],
  lessonId: string,
  courseLocale: string,
): PortalVideoFacts | null {
  return videoFacts(
    videosOf(ctx, [lessonId]),
    videoLocales(portalLocale(ctx, session, acceptLanguage), courseLocale),
  );
}

// ------------------------------------------------------------- structure

interface Seen {
  readonly tree: Tree;
  readonly seen: StructureVisibility;
}

/** Published lessons of each course of the tree (the tree holds only live rows). */
function publishedLessons(tree: Tree): Map<string, number> {
  const out = new Map<string, number>();
  for (const lesson of tree.structure.lessons.values()) {
    if (lesson.status !== 'published') continue;
    const courseId = tree.structure.modules.get(lesson.moduleId)?.courseId;
    if (courseId !== undefined) out.set(courseId, (out.get(courseId) ?? 0) + 1);
  }
  return out;
}

function visibleTo(ctx: CrmContext, contactId: string, courseId?: string): Seen {
  const tree = loadTree(ctx, courseId);
  return { tree, seen: structureVisibility(contactLiveTags(ctx, contactId), tree.structure) };
}

/** Visible modules of a course with their visible lessons, in the order shown to students. */
function shownOutline(
  ctx: CrmContext,
  { tree, seen }: Seen,
  courseId: string,
): Array<{ module: TreeRow; lessons: TreeRow[] }> {
  const descending = new Set(
    ctx.db
      .all<{ id: string }>(
        `SELECT id FROM course_modules WHERE course_id = ? AND lessons_desc = 1`,
        courseId,
      )
      .map((r) => r.id),
  );
  return tree.rows.modules
    .filter((m) => m.parent === courseId && seen.modules.has(m.id))
    .map((module) => {
      const lessons = tree.rows.lessons.filter(
        (l) => l.parent === module.id && seen.lessons.get(l.id)?.visible === true,
      );
      return { module, lessons: descending.has(module.id) ? lessons.reverse() : lessons };
    });
}

interface CourseRow {
  id: string;
  event_id: string | null;
  title: string;
  description: string;
  image_file: string | null;
  locale: string;
  status: CourseStatus;
}

function courseRow(ctx: CrmContext, id: string): CourseRow {
  const row = ctx.db.all<CourseRow>(
    `SELECT id, event_id, title, description, image_file, locale, status FROM courses WHERE id = ?`,
    id,
  )[0];
  if (row === undefined) throw notFound('course', id);
  return row;
}

// -------------------------------------------------------------------- ops

/** Before sign-in: settings the page needs, the logo key (never sent to browsers) and the language. */
export function portalConfig(
  ctx: CrmContext,
  input: { accept_language: readonly string[] },
): {
  enabled: boolean;
  title: string | null;
  welcome: string | null;
  translations: PortalSettings['translations'];
  primary_color: string | null;
  password_login: boolean;
  turnstile: boolean;
  logo_key: string | null;
  locale: Locale;
} {
  const settings = getPortalSettings(ctx);
  const workspace = getWorkspace(ctx);
  return {
    enabled: settings.enabled,
    title: settings.title,
    welcome: settings.welcome,
    translations: settings.translations,
    primary_color: settings.primary_color,
    password_login: settings.password_login,
    turnstile: settings.turnstile,
    logo_key: settings.use_workspace_logo ? workspace.logo_key : null,
    locale: portalLocale(ctx, null, input.accept_language),
  };
}

/** `GET /portal/api/me`: who is signed in (DC-1 checked: no visible lesson is a 403). */
export function portalMe(ctx: CrmContext, input: StudentInput): PortalMe {
  const session = requirePortalSession(ctx, input.token_hash, { access: true });
  const settings = getPortalSettings(ctx);
  const fresh = session.origin === 'link' && ctx.now() - session.created_at < PORTAL_STEP_UP_MS;
  return {
    first_name: session.contact.first_name,
    email: session.account.email,
    locale: portalLocale(ctx, session, input.accept_language),
    account_locale: session.account.locale,
    has_password: session.account.has_password,
    password_login: settings.password_login,
    current_password_required: session.account.has_password && !fresh,
  };
}

/** `GET /portal/api/catalog`: events and courses with at least one visible lesson. */
export function portalCatalog(ctx: CrmContext, input: StudentInput & UrlInput): PortalCatalog {
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  const visible = visibleTo(ctx, session.contact_id);
  const { tree, seen } = visible;
  if (seen.courses.size === 0) throw noAccess();
  const locale = portalLocale(ctx, session, input.accept_language);
  const lessons = new Map<string, number>();
  for (const [id, lesson] of seen.lessons) {
    if (!lesson.visible) continue;
    const moduleId = tree.structure.lessons.get(id)?.moduleId ?? '';
    const courseId = tree.structure.modules.get(moduleId)?.courseId ?? '';
    lessons.set(courseId, (lessons.get(courseId) ?? 0) + 1);
  }
  const courses = tree.rows.courses.filter((c) => seen.courses.has(c.id));
  const events = tree.rows.events.filter((e) => seen.events.has(e.id));
  const ids = [...courses, ...events].map((r) => r.id);
  const details = new Map(
    ctx.db
      .all<{ id: string; description: string; image_file: string | null }>(
        `SELECT id, description, image_file FROM courses WHERE id IN (SELECT value FROM json_each(?))
         UNION ALL
         SELECT id, description, image_file FROM course_events WHERE id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(courses.map((c) => c.id)),
        JSON.stringify(events.map((e) => e.id)),
      )
      .map((r) => [r.id, r]),
  );
  const translations = translationsIn(ctx, locale, ids);
  const published = publishedLessons(tree);
  const completed = completedLessonsOf(
    ctx.db,
    session.contact_id,
    courses.map((c) => c.id),
  );
  const card = (kind: 'course' | 'event', row: TreeRow) => {
    const detail = details.get(row.id);
    const texts = textsOf(translations, kind, {
      id: row.id,
      title: row.title,
      description: detail?.description ?? null,
    });
    return {
      id: row.id,
      title: texts.title,
      description: texts.description,
      image: imageUrl(input, detail?.image_file ?? null),
    };
  };
  const courseCard = (row: TreeRow): PortalCourseCard => ({
    ...card('course', row),
    lessons: lessons.get(row.id) ?? 0,
    percent: progressPercent(completed.get(row.id) ?? 0, published.get(row.id) ?? 0),
  });
  return {
    locale,
    events: events.map((e) => ({
      ...card('event', e),
      courses: courses.filter((c) => c.parent === e.id).map(courseCard),
    })),
    courses: courses.filter((c) => c.parent === null).map(courseCard),
  };
}

/** `GET /portal/api/courses/{id}`: the course with its visible modules and lessons. */
export function portalCourse(
  ctx: CrmContext,
  input: StudentInput & UrlInput & { course_id: string },
): PortalCourseDetail {
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  const visible = visibleTo(ctx, session.contact_id, input.course_id);
  if (!visible.seen.courses.has(input.course_id)) throw notFound('course', input.course_id);
  const locale = portalLocale(ctx, session, input.accept_language);
  const course = courseRow(ctx, input.course_id);
  const outline = shownOutline(ctx, visible, course.id);
  const event = visible.tree.rows.events.find((e) => e.id === course.event_id) ?? null;
  const lessonIds = outline.flatMap((o) => o.lessons.map((l) => l.id));
  const translations = translationsIn(ctx, locale, [
    course.id,
    ...(event === null ? [] : [event.id]),
    ...outline.map((o) => o.module.id),
    ...lessonIds,
  ]);
  const descriptions = new Map(
    ctx.db
      .all<{ id: string; description: string }>(
        `SELECT id, description FROM course_modules WHERE course_id = ?`,
        course.id,
      )
      .map((r) => [r.id, r.description]),
  );
  const videos = videosOf(ctx, lessonIds);
  const locales = videoLocales(locale, course.locale);
  const states = lessonStatesOf(ctx.db, session.contact_id, course.id);
  const item = (lesson: TreeRow): PortalLessonItem => {
    const own = videos.filter((v) => v.lesson_id === lesson.id);
    const ready = pickVideo(own, locales, isReady);
    const state = states.get(lesson.id);
    return {
      id: lesson.id,
      title: textsOf(translations, 'lesson', { ...lesson, description: null }).title,
      duration_s: ready?.duration_s ?? null,
      video: ready !== undefined,
      video_processing: ready === undefined && pickVideo(own, locales, isPending) !== undefined,
      started: state !== undefined,
      completed: state?.completed === true,
    };
  };
  const texts = textsOf(translations, 'course', course);
  return {
    locale,
    id: course.id,
    title: texts.title,
    description: texts.description,
    image: imageUrl(input, course.image_file),
    event:
      event === null
        ? null
        : {
            id: event.id,
            title: textsOf(translations, 'event', { ...event, description: null }).title,
          },
    percent: progressPercent(
      completedLessonsOf(ctx.db, session.contact_id, [course.id]).get(course.id) ?? 0,
      publishedLessons(visible.tree).get(course.id) ?? 0,
    ),
    modules: outline.map(({ module, lessons }) => {
      const moduleTexts = textsOf(translations, 'module', {
        ...module,
        description: descriptions.get(module.id) ?? null,
      });
      return {
        id: module.id,
        title: moduleTexts.title,
        description: moduleTexts.description,
        lessons: lessons.map(item),
      };
    }),
  };
}

/** A lesson as the worker completes it: the video facts become signed URLs there. */
export type PortalLessonData = Omit<PortalLessonDetail, 'video'> & {
  readonly video: PortalVideoFacts | null;
};

interface LessonRow {
  id: string;
  module_id: string;
  course_id: string;
  title: string;
  description: string;
  content: string | null;
}

interface FileRow {
  id: string;
  role: 'attachment' | 'chapter' | 'subtitle';
  locale: string | null;
  filename: string;
  content_type: string;
  size: number;
}

/** `GET /portal/api/lessons/{id}`: content, files, tracks, video facts, previous and next. */
export function portalLesson(
  ctx: CrmContext,
  input: StudentInput & Pick<UrlInput, 'url_base'> & { lesson_id: string },
): PortalLessonData {
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  const lesson = ctx.db.all<LessonRow>(
    `SELECT l.id, l.module_id, m.course_id, l.title, l.description, l.content
     FROM course_lessons l JOIN course_modules m ON m.id = l.module_id WHERE l.id = ?`,
    input.lesson_id,
  )[0];
  if (lesson === undefined) throw notFound('course lesson', input.lesson_id);
  const visible = visibleTo(ctx, session.contact_id, lesson.course_id);
  if (visible.seen.lessons.get(lesson.id)?.visible !== true) {
    throw notFound('course lesson', input.lesson_id);
  }
  const locale = portalLocale(ctx, session, input.accept_language);
  const course = courseRow(ctx, lesson.course_id);
  const order = shownOutline(ctx, visible, course.id).flatMap((o) => o.lessons);
  const at = order.findIndex((l) => l.id === lesson.id);
  const neighbours = [order[at - 1], order[at + 1]];
  const module = visible.tree.rows.modules.find((m) => m.id === lesson.module_id);
  const translations = translationsIn(ctx, locale, [
    lesson.id,
    lesson.module_id,
    course.id,
    ...neighbours.flatMap((l) => (l === undefined ? [] : [l.id])),
  ]);
  const link = (row: TreeRow | undefined) =>
    row === undefined
      ? null
      : { id: row.id, title: textsOf(translations, 'lesson', { ...row, description: null }).title };
  const texts = textsOf(translations, 'lesson', lesson);
  const files = ctx.db.all<FileRow>(
    `SELECT id, role, locale, filename, content_type, size FROM course_lesson_files
     WHERE lesson_id = ? AND deleted_at IS NULL ORDER BY position, id`,
    lesson.id,
  );
  const url = (id: string) => `${input.url_base}/portal/api/files/${id}`;
  const attachments: PortalFileLink[] = files
    .filter((f) => f.role === 'attachment' && (f.locale === null || f.locale === locale))
    .map((f) => ({
      id: f.id,
      filename: f.filename,
      content_type: f.content_type,
      size: f.size,
      url: url(f.id),
    }));
  const courseLocale: Locale = isLocale(course.locale) ? course.locale : DEFAULT_LOCALE;
  const tracks: PortalTrack[] = files
    .filter((f) => f.role !== 'attachment')
    .map((f) => ({
      id: f.id,
      kind: f.role === 'subtitle' ? 'subtitles' : 'chapters',
      locale: f.locale !== null && isLocale(f.locale) ? f.locale : courseLocale,
      url: url(f.id),
    }));
  const video = videoFacts(videosOf(ctx, [lesson.id]), videoLocales(locale, course.locale));
  const progress = progressRow(ctx.db, session.contact_id, lesson.id);
  const lastPosition = progress?.last_position_s ?? 0;
  return {
    locale,
    id: lesson.id,
    title: texts.title,
    description: texts.description,
    content_html: contentHtml(parseContent(texts.content)),
    course: { id: course.id, title: textsOf(translations, 'course', course).title },
    module: {
      id: lesson.module_id,
      title: textsOf(translations, 'module', {
        id: lesson.module_id,
        title: module?.title ?? '',
        description: null,
      }).title,
    },
    video,
    attachments,
    tracks,
    progress: {
      last_position_s: lastPosition,
      watched_s: progress?.watched_s ?? 0,
      completed: progress !== null && progress.completed_at !== null,
      // Only the video the position was saved on resumes; its own length decides the "almost over" cut.
      resume_s:
        video?.status === 'ready' && progress?.video_id === video.id
          ? resumeAt(lastPosition, video.duration_s ?? progress.duration_s)
          : null,
    },
    prev: link(neighbours[0]),
    next: link(neighbours[1]),
  };
}

/** `GET /portal/api/files/{id}`: a live file of a lesson the student sees (the worker streams it). */
export function portalFile(
  ctx: CrmContext,
  input: { token_hash: string; file_id: string },
): { r2_key: string; filename: string; content_type: string; size: number } {
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  const file = ctx.db.all<{
    lesson_id: string;
    r2_key: string;
    filename: string;
    content_type: string;
    size: number;
  }>(
    `SELECT lesson_id, r2_key, filename, content_type, size FROM course_lesson_files
     WHERE id = ? AND deleted_at IS NULL`,
    input.file_id,
  )[0];
  if (file === undefined) throw notFound('course lesson file', input.file_id);
  const access = lessonAccess(ctx, { lesson_id: file.lesson_id, contact_id: session.contact_id });
  if (!access.visible) throw notFound('course lesson file', input.file_id);
  return {
    r2_key: file.r2_key,
    filename: file.filename,
    content_type: file.content_type,
    size: file.size,
  };
}
