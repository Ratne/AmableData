import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { expect, it, vi } from 'vitest';
import { app } from '../../src/app';
import { insertApiKey } from '../../src/auth/store';
import { textToDoc } from '../../src/booking/messages';
import { catalog } from '../../src/mcp/catalog';
import { buildTools } from '../../src/mcp/tools';
import { courseSpecs } from '../../src/mcp/tools/courses';
import { SOURCES } from '../courses/video-helpers';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';
import { mcpClient } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const COURSES: Permission[] = ['courses:read', 'courses:write', 'courses:publish', 'contacts:read'];

it('builds, fills, publishes and checks a course with the course tools and call_operation', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.FILES = fakeR2();
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'courses-flow@acme.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  const base = '/api/v2/t/acme';
  const tag = await owner.post(`${base}/tags`, { name: 'Students' });
  const ada = await owner.post(`${base}/contacts`, { given_name: 'Ada' });
  const bob = await owner.post(`${base}/contacts`, { given_name: 'Bob' });
  const tagId = String(tag.body['id']);
  const adaId = String(ada.body['id']);
  const bobId = String(bob.body['id']);
  expect((await owner.post(`${base}/contacts/${adaId}/tags`, { tag_ids: [tagId] })).status).toBe(
    200,
  );
  const keyFor = async (scopes: Permission[], policy: string) => {
    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Courses flow fixture',
      prefix,
      hash,
      scopes,
      createdBy: user.id,
      now: h.clock.now,
      kind: 'agent',
      policy,
    });
    return key;
  };

  // Publish allowed, outbound not: everything but the URL imports.
  const agent = mcpClient(h, await keyFor(COURSES, '{"publish":"allow"}'), '2026');
  // The "Prepare drafts" preset: plain writes only.
  const drafts = mcpClient(h, await keyFor(COURSES, '{}'), '2026');
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await agent.client.callTool({ name, arguments: args });
    const [first] = result.content;
    if (first?.type !== 'text') throw new Error(`Missing output of ${name}`);
    return { isError: result.isError, data: JSON.parse(first.text) as Record<string, any> };
  };
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    expect(result.isError, `${name}: ${JSON.stringify(result.data)}`).toBe(false);
    return result.data;
  };
  // Operations without a named tool, as the courses reference tells agents to call them.
  const okOperation = (
    id: string,
    path_params: Record<string, string>,
    body?: Record<string, unknown>,
  ) => ok('call_operation', { id, path_params, ...(body !== undefined && { body }) });
  try {
    await agent.connect();
    await drafts.connect();

    const listed = (await agent.client.listTools()).tools.map((tool) => tool.name);
    expect(listed).toEqual(
      expect.arrayContaining([
        'create_course_event',
        'publish_course',
        'add_lesson_file',
        'start_lesson_video_upload',
        'preview_course_as_contact',
      ]),
    );
    // URL imports make the server fetch: hidden without the outbound class.
    expect(listed).not.toContain('import_lesson_video');
    expect(listed).not.toContain('import_lesson_file');
    const draftTools = (await drafts.client.listTools()).tools.map((tool) => tool.name);
    expect(draftTools).toEqual(
      expect.arrayContaining(['create_course', 'create_course_lesson', 'get_course_outline']),
    );
    for (const name of [
      'publish_course',
      'update_course',
      'add_lesson_file',
      'import_lesson_video',
    ])
      expect(draftTools).not.toContain(name);

    // The reference and the tool hints only point agents to operations that exist.
    const { contents } = await agent.client.readResource({ uri: 'amable://reference/courses' });
    const referenceText = 'text' in contents[0]! ? contents[0].text : '{}';
    const reference = JSON.parse(referenceText);
    const ids = Object.values(
      reference.call_operation as Record<string, Record<string, string>>,
    ).flatMap((group) => Object.values(group));
    expect(ids.length).toBeGreaterThan(20);
    const hints = buildTools(catalog())
      .filter(({ definition }) => courseSpecs.some(({ name }) => name === definition.name))
      .map(({ definition }) => definition.description);
    expect(hints).toHaveLength(21);
    const mentioned = [referenceText, ...hints].join(' ').match(/\b(?:publishing|crm)\.[a-z_]+/g);
    for (const id of [...ids, ...mentioned!]) expect(catalog().byId.has(id), id).toBe(true);
    expect(reference.workflows.video_from_local_file[0]).toContain('start_lesson_video_upload');

    const event = await ok('create_course_event', { title: 'Spring school' });
    expect(
      await okOperation(
        'publishing.patch_course_events_id',
        { id: String(event['id']) },
        { description: 'Open to everyone' },
      ),
    ).toMatchObject({ title: 'Spring school', description: 'Open to everyone' });
    const course = await ok('create_course', { title: 'Photography', event_id: event['id'] });
    expect(course).toMatchObject({ status: 'draft', event_id: event['id'] });
    const module = await ok('create_course_module', { course_id: course['id'], title: 'Basics' });

    // Plain text becomes the same Tiptap document as the platform's plain-text messages.
    const text = 'Welcome\nto the course\n\nNotes: https://example.test/notes';
    expect(
      await call('create_course_lesson', {
        module_id: module['id'],
        title: 'Camera',
        content: { type: 'doc', content: [] },
        content_text: text,
      }),
    ).toEqual({
      isError: true,
      data: { error: 'validation_failed', message: 'Send content or content_text, not both.' },
    });
    expect(
      await call('create_course_lesson', { module_id: module['id'], title: 'C', content_text: 1 }),
    ).toEqual({
      isError: true,
      data: { error: 'validation_failed', message: 'content_text must be a string.' },
    });
    const lesson = await ok('create_course_lesson', {
      module_id: module['id'],
      title: 'Camera',
      content_text: text,
    });
    const lessonId = String(lesson['id']);
    expect(await ok('get_course_lesson', { id: lessonId })).toMatchObject({
      status: 'draft',
      content: textToDoc(text),
    });
    expect(textToDoc(text)).toMatchObject({
      content: [
        { type: 'paragraph', content: [{ text: 'Welcome' }, { type: 'hardBreak' }, {}] },
        { content: [{ text: 'Notes: ' }, { marks: [{ type: 'link' }] }] },
      ],
    });
    expect(
      await ok('update_course_lesson', { id: lessonId, content_text: 'Shutter and aperture' }),
    ).toMatchObject({ content: textToDoc('Shutter and aperture') });
    // Translations take Tiptap JSON only: the example of the reference runs as it is.
    const translation = reference.translations.example;
    expect(
      await ok('call_operation', {
        ...translation,
        path_params: { ...translation.path_params, entity_id: lessonId },
      }),
    ).toMatchObject({
      translation: { locale: 'it', title: 'Fotocamera', content: textToDoc('Tempi e diaframmi') },
    });

    const access = await ok('update_course', {
      id: course['id'],
      access: { match: 'any', include: [tagId], exclude: [] },
    });
    expect(access['access']).toEqual({
      match: 'any',
      include: [{ id: tagId, name: 'Students', deleted: false }],
      exclude: [],
    });

    const pdf = new TextEncoder().encode('%PDF-1.7\n'.padEnd(300, 'x'));
    const file = await ok('add_lesson_file', {
      id: lessonId,
      filename: 'handout.pdf',
      body_base64: btoa(String.fromCharCode(...pdf)),
    });
    expect(file).toMatchObject({
      filename: 'handout.pdf',
      role: 'attachment',
      content_type: 'application/pdf',
      size: pdf.byteLength,
    });
    expect(
      await okOperation('publishing.get_course_lessons_id_files', { id: lessonId }),
    ).toMatchObject({ data: [{ id: file['id'], filename: 'handout.pdf' }] });
    const fileLink = await okOperation(
      'publishing.post_course_lessons_id_files_upload_url',
      { id: lessonId },
      { filename: 'workbook.pdf', size: pdf.byteLength },
    );
    expect(fileLink).toMatchObject({ file_id: expect.any(String), parts: 1 });
    expect(fileLink['curl'].split('\n')[0]).toBe(`F='./workbook.pdf'`);

    // A local video: signed links the agent runs with plain HTTP (curl), no API key.
    const video = SOURCES.mp4();
    const link = await ok('start_lesson_video_upload', {
      id: lessonId,
      filename: 'intro.mp4',
      size: video.byteLength,
    });
    expect(link).toMatchObject({ parts: 1, replaced_id: null });
    expect(link['upload_url_template']).toMatch(/\/api\/course-uploads\/[^/]+\/parts\/\{part\}$/);
    expect(link['curl'].split('\n')[0]).toBe(`F='./intro.mp4'`);
    const videoId = String(link['video_id']);
    expect(await ok('get_lesson_video', { id: videoId })).toMatchObject({ status: 'uploading' });
    const put = await app.request(
      link['upload_url_template'].replace('{part}', '1'),
      {
        method: 'PUT',
        headers: { 'content-length': String(video.byteLength) },
        body: video,
      },
      h.env,
    );
    expect(put.status).toBe(200);
    const done = await app.request(
      link['complete_url'],
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ parts: [await put.json()] }),
      },
      h.env,
    );
    expect(done.status).toBe(200);
    expect(await ok('get_lesson_video', { id: videoId })).toMatchObject({
      status: 'queued',
      source_container: 'mp4',
    });

    // Publishing is a publish-class action: refused for the drafts key before any dispatch.
    const refused = await drafts.client.callTool({
      name: 'call_operation',
      arguments: { id: 'publishing.post_courses_id_publish', path_params: { id: course['id'] } },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.parse((refused.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
      status: 403,
      error: 'risk_class_disabled',
      class: 'publish',
    });
    expect((await owner.get(`${base}/courses/${String(course['id'])}`)).body).toMatchObject({
      status: 'draft',
    });
    expect(await ok('publish_course_lesson', { id: lessonId })).toMatchObject({
      status: 'published',
    });
    expect(await ok('publish_course', { id: course['id'] })).toMatchObject({
      status: 'published',
    });

    const seen = await ok('preview_course_as_contact', { id: course['id'], contact_id: adaId });
    expect(seen).toMatchObject({
      catalog: {
        events: [{ id: event['id'], courses: [{ id: course['id'], title: 'Photography' }] }],
      },
      course: {
        visible: true,
        modules: [{ visible: true, lessons: [{ id: lessonId, access: 'granted', visible: true }] }],
      },
    });
    expect(
      await ok('preview_course_as_contact', { id: course['id'], contact_id: bobId }),
    ).toMatchObject({
      catalog: { events: [], courses: [] },
      course: {
        visible: false,
        modules: [{ lessons: [{ access: 'not_granted', visible: false }] }],
      },
    });

    expect(await ok('get_course_outline', { id: course['id'] })).toMatchObject({
      course: { status: 'published', published_lesson_count: 1 },
      modules: [
        {
          title: 'Basics',
          lessons: [
            {
              id: lessonId,
              status: 'published',
              file_count: 1,
              videos: [{ id: videoId, status: 'queued' }],
            },
          ],
        },
      ],
    });
    expect(await ok('list_course_events', {})).toMatchObject({
      data: [{ id: event['id'], course_count: 1 }],
    });

    const courseId = String(course['id']);
    expect(await okOperation('publishing.get_courses_id_report', { id: courseId })).toMatchObject({
      lessons: [{ id: lessonId, started: 0, completed: 0 }],
    });
    expect(
      await okOperation('publishing.post_course_lessons_id_unpublish', { id: lessonId }),
    ).toMatchObject({ status: 'draft' });
    expect(
      await okOperation('publishing.post_courses_id_unpublish', { id: courseId }),
    ).toMatchObject({ status: 'draft' });
  } finally {
    await agent.client.close();
    await drafts.client.close();
  }
});
