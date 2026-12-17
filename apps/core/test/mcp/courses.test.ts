import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { riskOf } from '../../src/mcp/risk';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';
import { mcpClient } from './helpers';

const uri = 'amable://reference/courses';
const TOOLS = ['list_courses', 'get_course_outline'];

it('serves the course tools and reference to course keys only', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'courses-mcp@acme.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  const course = await owner.post('/api/v2/t/acme/courses', { title: 'Photography' });
  const module = await owner.post('/api/v2/t/acme/courseModules', {
    course_id: course.body['id'],
    title: 'Basics',
  });
  await owner.post('/api/v2/t/acme/courseLessons', {
    module_id: module.body['id'],
    title: 'Camera',
  });
  const keyFor = async (scopes: Permission[]) => {
    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Courses fixture',
      prefix,
      hash,
      scopes,
      createdBy: user.id,
      now: h.clock.now,
      kind: 'agent',
    });
    return key;
  };

  const reader = mcpClient(h, await keyFor(['courses:read']), '2026');
  const stranger = mcpClient(h, await keyFor(['contacts:read']), '2026');
  try {
    await reader.connect();
    await stranger.connect();
    const names = (await reader.client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(TOOLS));
    expect((await reader.client.listResources()).resources).toMatchObject([
      { uri, name: 'courses', mimeType: 'application/json' },
    ]);
    const { contents } = await reader.client.readResource({ uri });
    const reference = JSON.parse('text' in contents[0]! ? contents[0].text : '{}');
    expect(reference).toMatchObject({
      access: { deleted_tags: expect.stringContaining('Fail closed') },
      files: { roles: ['attachment', 'chapter', 'subtitle'] },
    });

    const textOf = (result: Awaited<ReturnType<typeof reader.client.callTool>>) => {
      const [content] = result.content;
      if (result.isError !== false || content?.type !== 'text') throw new Error('Expected text');
      return JSON.parse(content.text) as Record<string, unknown>;
    };
    const page = textOf(await reader.client.callTool({ name: 'list_courses', arguments: {} }));
    expect(page['data']).toMatchObject([
      { id: course.body['id'], title: 'Photography', lesson_count: 1 },
    ]);
    const outline = await reader.client.callTool({
      name: 'get_course_outline',
      arguments: { id: course.body['id'] },
    });
    expect(textOf(outline)).toMatchObject({
      modules: [{ title: 'Basics', lessons: [{ title: 'Camera', status: 'draft' }] }],
    });
    // The progress of a contact needs contacts:read as well.
    expect(names).not.toContain('get_contact_courses');
    const contact = await owner.post('/api/v2/t/acme/contacts', { given_name: 'Ada' });
    const both = mcpClient(h, await keyFor(['courses:read', 'contacts:read']), '2026');
    try {
      await both.connect();
      expect((await both.client.listTools()).tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([...TOOLS, 'get_contact_courses']),
      );
      expect(
        textOf(
          await both.client.callTool({
            name: 'get_contact_courses',
            arguments: { id: contact.body['id'] },
          }),
        ),
      ).toEqual({ contact_id: contact.body['id'], courses: [] });
    } finally {
      await both.client.close();
    }

    const hidden = (await stranger.client.listTools()).tools.map((tool) => tool.name);
    for (const name of [...TOOLS, 'get_contact_courses']) expect(hidden).not.toContain(name);
    expect((await stranger.client.listResources()).resources).toEqual([]);
  } finally {
    await reader.client.close();
    await stranger.client.close();
  }
});

it('classifies what students see as publish and the upload plumbing as write', () => {
  expect(
    Object.fromEntries(
      [
        'publishing.post_courses_id_publish',
        'publishing.post_courses_id_unpublish',
        'publishing.post_course_lessons_id_files_uploads_upload_complete',
        'publishing.patch_course_lesson_files_id',
        'publishing.delete_course_lesson_files_id',
        'publishing.post_course_lesson_files_id_restore',
        'publishing.post_course_lessons_id_files_uploads',
        'publishing.put_course_lessons_id_files_uploads_upload_parts_part',
        'publishing.delete_course_lessons_id_files_uploads_upload',
        'publishing.get_course_lessons_id_files',
        'publishing.get_course_lesson_files_id_content',
        'publishing.get_courses_id_students',
        'publishing.get_courses_id_students_export',
        'publishing.get_courses_id_report',
        'publishing.get_contacts_id_courses',
      ].map((id) => [id, riskOf(id)?.class]),
    ),
  ).toEqual({
    'publishing.post_courses_id_publish': 'publish',
    'publishing.post_courses_id_unpublish': 'publish',
    'publishing.post_course_lessons_id_files_uploads_upload_complete': 'publish',
    'publishing.patch_course_lesson_files_id': 'publish',
    'publishing.delete_course_lesson_files_id': 'publish',
    'publishing.post_course_lesson_files_id_restore': 'publish',
    'publishing.post_course_lessons_id_files_uploads': 'write',
    'publishing.put_course_lessons_id_files_uploads_upload_parts_part': 'write',
    'publishing.delete_course_lessons_id_files_uploads_upload': 'write',
    'publishing.get_course_lessons_id_files': 'read',
    'publishing.get_course_lesson_files_id_content': 'read',
    'publishing.get_courses_id_students': 'read',
    'publishing.get_courses_id_students_export': 'read',
    'publishing.get_courses_id_report': 'read',
    'publishing.get_contacts_id_courses': 'read',
  });
});
