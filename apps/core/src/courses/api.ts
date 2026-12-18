import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  courseDetailSchema,
  courseEventDetailSchema,
  courseEventSchema,
  courseLessonDetailSchema,
  courseModuleDetailSchema,
  courseOrderResultSchema,
  courseOrderSchema,
  courseOutlineQuerySchema,
  courseOutlineSchema,
  coursePreviewAsSchema,
  coursePreviewSchema,
  courseSchema,
  courseTranslationDeletedSchema,
  courseTranslationParamsSchema,
  courseTranslationResultSchema,
  createCourseEventSchema,
  createCourseLessonSchema,
  createCourseModuleSchema,
  createCourseSchema,
  deletedResponseSchema,
  duplicateCourseSchema,
  idParamSchema,
  courseTrashPageSchema,
  listCourseEventsQuerySchema,
  listCoursesQuerySchema,
  listCourseTrashQuerySchema,
  pageWithTotalOf,
  putCourseTranslationSchema,
  updateCourseEventSchema,
  updateCourseLessonSchema,
  updateCourseModuleSchema,
  updateCourseSchema,
} from '@amable/api-types';
import type { Context } from 'hono';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { invalidMany } from '../crm/errors';
import { audit, type AppEnv } from '../middleware';
import { registerCourseFileRoutes } from './files-api';
import { registerPortalRoutes } from './portal/api';
import { registerCourseStatsRoutes } from './stats-api';
import { registerCourseVideoRoutes } from './videos-api';
import { registerCourseIngestRoutes } from './ingest-api';

type Ctx = Context<AppEnv>;

const eventsTag = ['Course events'];
const coursesTag = ['Courses'];
const modulesTag = ['Course modules'];
const lessonsTag = ['Course lessons'];
const translationsTag = ['Course translations'];

const ACCESS_NOTE =
  '`access` replaces the access rules: `{ match: any|all, include: tag_id[], exclude: tag_id[] }` (max 50 + 50; unknown or deleted tags and a tag both included and excluded are a 422). An exclude always wins and is inherited by everything below; an include at any level of the chain grants access.';

/** Keys of a PATCH body, for the audit details. */
function fields(body: object): string {
  return Object.keys(body).join(',');
}

/** Optional JSON body (the duplicate route accepts none). */
async function optionalBody<T extends z.ZodType>(c: Ctx, schema: T): Promise<z.output<T>> {
  const raw: unknown = await c.req.json().catch(() => ({}));
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw invalidMany(
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

/** Courses REST v2 routes (relative to `/api/v2/t/{slug}`). */
export function registerCoursesRoutes(router: OpenAPIHono<AppEnv>): void {
  // ---------------------------------------------------------------- events
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseEvents',
      tags: eventsTag,
      summary: 'List course events in their order',
      description:
        'Events group courses in the catalog. `include_deleted=true` also lists the trash. `include_total=true` also counts the matches (`total`).',
      request: { query: listCourseEventsQuerySchema },
      responses: { 200: json(pageWithTotalOf(courseEventSchema), 'A page of events') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.events.list', c.req.valid('query')), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseEvents',
      tags: eventsTag,
      summary: 'Create a course event (last in the order)',
      description: ACCESS_NOTE,
      request: { body: jsonBody(createCourseEventSchema) },
      responses: { 201: json(courseEventDetailSchema, 'The event') },
    }),
    async (c) => {
      const event = await callCrm(c, 'courses.events.create', c.req.valid('json'));
      await audit(c, 'courses.event_created', {
        target: event.id,
        details: { title: event.title },
      });
      return c.json(event, 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courseEvents/order',
      tags: eventsTag,
      summary: 'Reorder the events',
      description: '`ids` must list every event not in the trash exactly once (422 otherwise).',
      request: { body: jsonBody(courseOrderSchema) },
      responses: { 200: json(courseOrderResultSchema, 'The new order') },
    }),
    async (c) => {
      const result = await callCrm(c, 'courses.events.reorder', c.req.valid('json'));
      await audit(c, 'courses.events_reordered', { details: { count: result.ids.length } });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseEvents/{id}',
      tags: eventsTag,
      summary: 'Get a course event with its access rules, translations and course count',
      request: { params: idParamSchema },
      responses: { 200: json(courseEventDetailSchema, 'The event') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.events.get', c.req.valid('param')), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'patch',
      path: '/courseEvents/{id}',
      tags: eventsTag,
      summary: 'Update a course event',
      description: ACCESS_NOTE,
      request: { params: idParamSchema, body: jsonBody(updateCourseEventSchema) },
      responses: { 200: json(courseEventDetailSchema, 'The event') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const event = await callCrm(c, 'courses.events.update', { id, data: body });
      await audit(c, 'courses.event_updated', { target: id, details: { fields: fields(body) } });
      return c.json(event, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseEvents/{id}',
      tags: eventsTag,
      summary: 'Move a course event and all its courses to the trash (restorable for 30 days)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.events.delete', { id });
      await audit(c, 'courses.event_deleted', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseEvents/{id}/restore',
      tags: eventsTag,
      summary: 'Restore a course event with the content deleted together with it',
      request: { params: idParamSchema },
      responses: { 200: json(courseEventDetailSchema, 'The event') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const event = await callCrm(c, 'courses.events.restore', { id });
      await audit(c, 'courses.event_restored', { target: id });
      return c.json(event, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courseEvents/{id}/courses/order',
      tags: eventsTag,
      summary: 'Reorder the courses of an event',
      description:
        '`ids` must list every course of the event not in the trash exactly once (422 otherwise).',
      request: { params: idParamSchema, body: jsonBody(courseOrderSchema) },
      responses: { 200: json(courseOrderResultSchema, 'The new order') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.reorder', {
        event_id: id,
        ids: c.req.valid('json').ids,
      });
      await audit(c, 'courses.courses_reordered', {
        target: id,
        details: { count: result.ids.length },
      });
      return c.json(result, 200);
    },
  );

  // --------------------------------------------------------------- courses
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courses',
      tags: coursesTag,
      summary: 'List courses in their order, with module and lesson counts',
      description:
        '`event_id=none` lists the courses outside any event. `include_deleted=true` also lists the trash. `include_total=true` also counts the matches (`total`).',
      request: { query: listCoursesQuerySchema },
      responses: { 200: json(pageWithTotalOf(courseSchema), 'A page of courses') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.list', c.req.valid('query')), 200),
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseTrash',
      tags: coursesTag,
      summary: 'List the trash of the courses, newest first',
      description:
        'Without `course_id` the events and courses in the trash, with it the modules and lessons of that course. A course deleted together with its event (a lesson with its module) comes back with it: it is not listed but counted in `with_children`. `parent.deleted`: the event or module is in the trash too and must be restored first. Items stay restorable for 30 days. `include_total=true` also counts them (`total`).',
      request: { query: listCourseTrashQuerySchema },
      responses: { 200: json(courseTrashPageSchema, 'A page of the trash') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.trash.list', c.req.valid('query')), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courses',
      tags: coursesTag,
      summary: 'Create a draft course (last in its event)',
      description: `\`locale\` (language of the base texts) defaults to the workspace language. ${ACCESS_NOTE}`,
      request: { body: jsonBody(createCourseSchema) },
      responses: { 201: json(courseDetailSchema, 'The course') },
    }),
    async (c) => {
      const course = await callCrm(c, 'courses.create', c.req.valid('json'));
      await audit(c, 'courses.course_created', {
        target: course.id,
        details: { title: course.title },
      });
      return c.json(course, 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courses/order',
      tags: coursesTag,
      summary: 'Reorder the courses outside any event',
      description:
        '`ids` must list every course without event not in the trash exactly once (422 otherwise).',
      request: { body: jsonBody(courseOrderSchema) },
      responses: { 200: json(courseOrderResultSchema, 'The new order') },
    }),
    async (c) => {
      const result = await callCrm(c, 'courses.reorder', {
        event_id: null,
        ids: c.req.valid('json').ids,
      });
      await audit(c, 'courses.courses_reordered', { details: { count: result.ids.length } });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courses/{id}',
      tags: coursesTag,
      summary: 'Get a course with its access rules and translations',
      request: { params: idParamSchema },
      responses: { 200: json(courseDetailSchema, 'The course') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.get', c.req.valid('param')), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'patch',
      path: '/courses/{id}',
      tags: coursesTag,
      summary: 'Update a course',
      description: `A new \`event_id\` moves the course (last in the new event; null = outside any event). ${ACCESS_NOTE}`,
      request: { params: idParamSchema, body: jsonBody(updateCourseSchema) },
      responses: { 200: json(courseDetailSchema, 'The course') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const course = await callCrm(c, 'courses.update', { id, data: body });
      await audit(c, 'courses.course_updated', { target: id, details: { fields: fields(body) } });
      return c.json(course, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courses/{id}',
      tags: coursesTag,
      summary: 'Move a course with its modules and lessons to the trash (restorable for 30 days)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.delete', { id });
      await audit(c, 'courses.course_deleted', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courses/{id}/restore',
      tags: coursesTag,
      summary: 'Restore a course with the content deleted together with it',
      description: 'Its event must not be in the trash (409).',
      request: { params: idParamSchema },
      responses: { 200: json(courseDetailSchema, 'The course') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const course = await callCrm(c, 'courses.restore', { id });
      await audit(c, 'courses.course_restored', { target: id });
      return c.json(course, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courses/{id}/duplicate',
      tags: coursesTag,
      summary: 'Copy a course in draft',
      description:
        'Copies modules, lessons (in draft), texts, translations and access rules. Attachments and videos are not copied.',
      request: {
        params: idParamSchema,
        body: {
          required: false,
          content: { 'application/json': { schema: duplicateCourseSchema } },
        },
      },
      responses: { 201: json(courseDetailSchema, 'The copy') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = await optionalBody(c, duplicateCourseSchema);
      const copy = await callCrm(c, 'courses.duplicate', { id, data });
      await audit(c, 'courses.course_duplicated', { target: copy.id, details: { source_id: id } });
      return c.json(copy, 201);
    },
  );
  router.openapi(
    crmRoute('courses:publish', {
      method: 'post',
      path: '/courses/{id}/publish',
      tags: coursesTag,
      summary:
        'Publish a course: its published lessons become visible to the students who have access',
      request: { params: idParamSchema },
      responses: { 200: json(courseDetailSchema, 'The course') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const course = await callCrm(c, 'courses.publish', { id });
      await audit(c, 'courses.course_published', { target: id });
      return c.json(course, 200);
    },
  );
  router.openapi(
    crmRoute('courses:publish', {
      method: 'post',
      path: '/courses/{id}/unpublish',
      tags: coursesTag,
      summary: 'Take a course back to draft: students stop seeing it',
      request: { params: idParamSchema },
      responses: { 200: json(courseDetailSchema, 'The course') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const course = await callCrm(c, 'courses.unpublish', { id });
      await audit(c, 'courses.course_unpublished', { target: id });
      return c.json(course, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courses/{id}/outline',
      tags: coursesTag,
      summary: 'Modules and lessons of a course in admin order, with attachment counts',
      request: { params: idParamSchema, query: courseOutlineQuerySchema },
      responses: { 200: json(courseOutlineSchema, 'The outline') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'courses.outline', { ...c.req.valid('param'), ...c.req.valid('query') }),
        200,
      ),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courses/{id}/modules/order',
      tags: coursesTag,
      summary: 'Reorder the modules of a course',
      description:
        '`ids` must list every module of the course not in the trash exactly once (422 otherwise).',
      request: { params: idParamSchema, body: jsonBody(courseOrderSchema) },
      responses: { 200: json(courseOrderResultSchema, 'The new order') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.modules.reorder', {
        course_id: id,
        ids: c.req.valid('json').ids,
      });
      await audit(c, 'courses.modules_reordered', {
        target: id,
        details: { count: result.ids.length },
      });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute(
      'courses:read',
      {
        method: 'post',
        path: '/courses/{id}/preview-as',
        tags: coursesTag,
        summary: 'See the catalog and the lessons of this course as a contact would',
        description:
          'Read only: applies the access rules and the publication state for the contact, without sessions, signed URLs or progress. Also needs `contacts:read`.',
        request: { params: idParamSchema, body: jsonBody(coursePreviewAsSchema) },
        responses: { 200: json(coursePreviewSchema, 'What the contact sees') },
      },
      { anyOf: ['contacts:read'] },
    ),
    async (c) => {
      const { id } = c.req.valid('param');
      const { contact_id } = c.req.valid('json');
      const preview = await callCrm(c, 'courses.previewAs', { course_id: id, contact_id });
      await audit(c, 'courses.preview_as', { target: id, details: { contact_id } });
      return c.json(preview, 200);
    },
  );

  // --------------------------------------------------------------- modules
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseModules',
      tags: modulesTag,
      summary: 'Create a module (last in its course)',
      description: `\`lessons_desc\` shows the lessons to students newest first. ${ACCESS_NOTE}`,
      request: { body: jsonBody(createCourseModuleSchema) },
      responses: { 201: json(courseModuleDetailSchema, 'The module') },
    }),
    async (c) => {
      const module = await callCrm(c, 'courses.modules.create', c.req.valid('json'));
      await audit(c, 'courses.module_created', {
        target: module.id,
        details: { course_id: module.course_id, title: module.title },
      });
      return c.json(module, 201);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseModules/{id}',
      tags: modulesTag,
      summary: 'Get a module with its access rules and translations',
      request: { params: idParamSchema },
      responses: { 200: json(courseModuleDetailSchema, 'The module') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.modules.get', c.req.valid('param')), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'patch',
      path: '/courseModules/{id}',
      tags: modulesTag,
      summary: 'Update a module',
      description: ACCESS_NOTE,
      request: { params: idParamSchema, body: jsonBody(updateCourseModuleSchema) },
      responses: { 200: json(courseModuleDetailSchema, 'The module') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const module = await callCrm(c, 'courses.modules.update', { id, data: body });
      await audit(c, 'courses.module_updated', { target: id, details: { fields: fields(body) } });
      return c.json(module, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseModules/{id}',
      tags: modulesTag,
      summary: 'Move a module and its lessons to the trash (restorable for 30 days)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.modules.delete', { id });
      await audit(c, 'courses.module_deleted', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseModules/{id}/restore',
      tags: modulesTag,
      summary: 'Restore a module with the lessons deleted together with it',
      description: 'Its course must not be in the trash (409).',
      request: { params: idParamSchema },
      responses: { 200: json(courseModuleDetailSchema, 'The module') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const module = await callCrm(c, 'courses.modules.restore', { id });
      await audit(c, 'courses.module_restored', { target: id });
      return c.json(module, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courseModules/{id}/lessons/order',
      tags: modulesTag,
      summary: 'Reorder the lessons of a module',
      description:
        '`ids` must list every lesson of the module not in the trash exactly once (422 otherwise).',
      request: { params: idParamSchema, body: jsonBody(courseOrderSchema) },
      responses: { 200: json(courseOrderResultSchema, 'The new order') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.lessons.reorder', {
        module_id: id,
        ids: c.req.valid('json').ids,
      });
      await audit(c, 'courses.lessons_reordered', {
        target: id,
        details: { count: result.ids.length },
      });
      return c.json(result, 200);
    },
  );

  // --------------------------------------------------------------- lessons
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons',
      tags: lessonsTag,
      summary: 'Create a draft lesson (last in its module)',
      description: `\`description\` is plain text (max 5000), \`content\` a rich text document (max 256 KB). ${ACCESS_NOTE}`,
      request: { body: jsonBody(createCourseLessonSchema) },
      responses: { 201: json(courseLessonDetailSchema, 'The lesson') },
    }),
    async (c) => {
      const lesson = await callCrm(c, 'courses.lessons.create', c.req.valid('json'));
      await audit(c, 'courses.lesson_created', {
        target: lesson.id,
        details: { module_id: lesson.module_id, title: lesson.title },
      });
      return c.json(lesson, 201);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseLessons/{id}',
      tags: lessonsTag,
      summary: 'Get a lesson with its content, access rules and translations',
      request: { params: idParamSchema },
      responses: { 200: json(courseLessonDetailSchema, 'The lesson') },
    }),
    async (c) => c.json(await callCrm(c, 'courses.lessons.get', c.req.valid('param')), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'patch',
      path: '/courseLessons/{id}',
      tags: lessonsTag,
      summary: 'Update a lesson or move it to another module of the same course',
      description: `A new \`module_id\` must belong to the same course (422 \`cross_course_move\` otherwise); the lesson goes last. ${ACCESS_NOTE}`,
      request: { params: idParamSchema, body: jsonBody(updateCourseLessonSchema) },
      responses: { 200: json(courseLessonDetailSchema, 'The lesson') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const lesson = await callCrm(c, 'courses.lessons.update', { id, data: body });
      await audit(c, 'courses.lesson_updated', { target: id, details: { fields: fields(body) } });
      return c.json(lesson, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseLessons/{id}',
      tags: lessonsTag,
      summary: 'Move a lesson and its attachments to the trash (restorable for 30 days)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.lessons.delete', { id });
      await audit(c, 'courses.lesson_deleted', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/restore',
      tags: lessonsTag,
      summary: 'Restore a lesson with the attachments deleted together with it',
      description: 'Its module must not be in the trash (409).',
      request: { params: idParamSchema },
      responses: { 200: json(courseLessonDetailSchema, 'The lesson') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const lesson = await callCrm(c, 'courses.lessons.restore', { id });
      await audit(c, 'courses.lesson_restored', { target: id });
      return c.json(lesson, 200);
    },
  );
  router.openapi(
    crmRoute('courses:publish', {
      method: 'post',
      path: '/courseLessons/{id}/publish',
      tags: lessonsTag,
      summary:
        'Publish a lesson: visible to the students who have access once its course is published',
      request: { params: idParamSchema },
      responses: { 200: json(courseLessonDetailSchema, 'The lesson') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const lesson = await callCrm(c, 'courses.lessons.publish', { id });
      await audit(c, 'courses.lesson_published', { target: id });
      return c.json(lesson, 200);
    },
  );
  router.openapi(
    crmRoute('courses:publish', {
      method: 'post',
      path: '/courseLessons/{id}/unpublish',
      tags: lessonsTag,
      summary: 'Take a lesson back to draft: students stop seeing it',
      request: { params: idParamSchema },
      responses: { 200: json(courseLessonDetailSchema, 'The lesson') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const lesson = await callCrm(c, 'courses.lessons.unpublish', { id });
      await audit(c, 'courses.lesson_unpublished', { target: id });
      return c.json(lesson, 200);
    },
  );

  // ---------------------------------------------------------- translations
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courseTranslations/{entity_kind}/{entity_id}/{locale}',
      tags: translationsTag,
      summary: 'Set the translation of an event, course, module or lesson in one language',
      description:
        'Replaces the translation: omitted fields are null and students see the base text for them. With every field null the translation is removed. `content` only for lessons.',
      request: {
        params: courseTranslationParamsSchema,
        body: jsonBody(putCourseTranslationSchema),
      },
      responses: {
        200: json(courseTranslationResultSchema, 'The translation (null when removed)'),
      },
    }),
    async (c) => {
      const params = c.req.valid('param');
      const result = await callCrm(c, 'courses.translations.put', {
        ...params,
        data: c.req.valid('json'),
      });
      await audit(
        c,
        result.translation === null ? 'courses.translation_deleted' : 'courses.translation_saved',
        {
          target: params.entity_id,
          details: { entity_kind: params.entity_kind, locale: params.locale },
        },
      );
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseTranslations/{entity_kind}/{entity_id}/{locale}',
      tags: translationsTag,
      summary: 'Remove the translation of an entity in one language',
      request: { params: courseTranslationParamsSchema },
      responses: { 200: json(courseTranslationDeletedSchema, 'Removed') },
    }),
    async (c) => {
      const params = c.req.valid('param');
      const result = await callCrm(c, 'courses.translations.delete', params);
      await audit(c, 'courses.translation_deleted', {
        target: params.entity_id,
        details: { entity_kind: params.entity_kind, locale: params.locale },
      });
      return c.json(result, 200);
    },
  );

  // ---------------------------------------------------------- lesson files
  registerCourseFileRoutes(router);
  // --------------------------------------------------------- lesson videos
  registerCourseVideoRoutes(router);
  // ------------------------ URL imports, upload links, inline files (agents)
  registerCourseIngestRoutes(router);
  // -------------------------------------------------------- student portal
  registerPortalRoutes(router);
  // ------------------------------------------------------------ statistics
  registerCourseStatsRoutes(router);
}
