import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { fakeTenantDbNamespace } from '../crm/helpers';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';

const BASE = '/api/v2/t/acme';
const READERS: readonly Role[] = ['owner', 'admin', 'marketer', 'analyst', 'viewer'];
const WRITERS: readonly Role[] = ['owner', 'admin', 'marketer'];

let h: Harness;
const clients = {} as Record<Role, TestClient>;

async function forEachRole(
  fn: (client: TestClient) => Promise<{ status: number }>,
): Promise<Record<Role, number>> {
  const out = {} as Record<Role, number>;
  for (const role of ROLES) out[role] = (await fn(clients[role])).status;
  return out;
}

function expectByRole(results: Record<Role, number>, allowed: readonly Role[], ok: number) {
  expect(results).toEqual(
    Object.fromEntries(ROLES.map((role) => [role, allowed.includes(role) ? ok : 403])),
  );
}

const id = (res: { body: Record<string, unknown> }) => String(res.body['id']);

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const acme = await seedTenant(h, 'acme');
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test`, name: `The ${role}` });
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
});

describe('courses REST v2', () => {
  it('applies courses:read / write / publish to the six roles', async () => {
    const course = await clients.owner.post(`${BASE}/courses`, { title: 'Roles' });
    expect(course.status).toBe(201);
    const courseId = id(course);
    expectByRole(await forEachRole((c) => c.get(`${BASE}/courses`)), READERS, 200);
    expectByRole(await forEachRole((c) => c.get(`${BASE}/courseEvents`)), READERS, 200);
    expectByRole(
      await forEachRole((c) => c.get(`${BASE}/courses/${courseId}/outline`)),
      READERS,
      200,
    );
    expectByRole(
      await forEachRole((c) => c.post(`${BASE}/courses`, { title: 'By role' })),
      WRITERS,
      201,
    );
    expectByRole(
      await forEachRole((c) =>
        c.post(`${BASE}/courseModules`, { course_id: courseId, title: 'M' }),
      ),
      WRITERS,
      201,
    );
    expectByRole(
      await forEachRole((c) => c.post(`${BASE}/courses/${courseId}/publish`)),
      WRITERS,
      200,
    );
    expectByRole(
      await forEachRole((c) => c.post(`${BASE}/courses/${courseId}/unpublish`)),
      WRITERS,
      200,
    );
    expectByRole(
      await forEachRole((c) =>
        c.request('PUT', `${BASE}/courseTranslations/course/${courseId}/it`, { title: 'Ruoli' }),
      ),
      WRITERS,
      200,
    );
  });

  it('pages the lists and the trash with their totals over REST (courses:read)', async () => {
    const event = await clients.owner.post(`${BASE}/courseEvents`, { title: 'Totals' });
    const course = await clients.owner.post(`${BASE}/courses`, {
      title: 'Totals course',
      event_id: id(event),
    });
    const list = await clients.viewer.get(
      `${BASE}/courses?event_id=${id(event)}&limit=1&include_total=true`,
    );
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ total: 1, next_cursor: null });
    expect((await clients.viewer.get(`${BASE}/courses?limit=1`)).body['total']).toBeNull();
    expect(
      (await clients.viewer.get(`${BASE}/courseEvents?q=totals&include_total=true`)).body['total'],
    ).toBe(1);
    expect((await clients.owner.delete(`${BASE}/courseEvents/${id(event)}`)).status).toBe(200);
    expectByRole(await forEachRole((c) => c.get(`${BASE}/courseTrash`)), READERS, 200);
    const trash = await clients.viewer.get(`${BASE}/courseTrash?limit=200&include_total=true`);
    expect(trash.body['total']).toBe((trash.body['data'] as unknown[]).length);
    expect(trash.body['data']).toContainEqual(
      expect.objectContaining({ kind: 'event', id: id(event), parent: null, with_children: 1 }),
    );
    expect(JSON.stringify(trash.body['data'])).not.toContain(id(course));
    const contents = await clients.viewer.get(
      `${BASE}/courseTrash?course_id=${id(course)}&include_total=true`,
    );
    expect(contents.body).toMatchObject({ data: [], next_cursor: null, total: 0 });
    expect((await clients.viewer.get(`${BASE}/courseTrash?course_id=nope`)).status).toBe(404);
    for (const bad of ['limit=0', 'limit=201', 'include_total=yes', 'cursor=garbage'])
      expect((await clients.viewer.get(`${BASE}/courseTrash?${bad}`)).status, bad).toBe(
        bad.startsWith('cursor') ? 400 : 422,
      );
  });

  it('previews as a contact with courses:read and contacts:read, audited', async () => {
    const tag = await clients.owner.post(`${BASE}/tags`, { name: 'Student' });
    expect(tag.status).toBe(201);
    const contact = await clients.owner.post(`${BASE}/contacts`, {
      given_name: 'Ada',
      emails: [{ email: 'ada@acme.test' }],
    });
    expect(contact.status).toBe(201);
    const course = await clients.marketer.post(`${BASE}/courses`, {
      title: 'Preview',
      access: { include: [id(tag)], exclude: [] },
    });
    const module = await clients.marketer.post(`${BASE}/courseModules`, {
      course_id: id(course),
      title: 'M',
    });
    const lesson = await clients.marketer.post(`${BASE}/courseLessons`, {
      module_id: id(module),
      title: 'L',
    });
    expect(
      (await clients.marketer.post(`${BASE}/courseLessons/${id(lesson)}/publish`)).status,
    ).toBe(200);
    expect((await clients.marketer.post(`${BASE}/courses/${id(course)}/publish`)).status).toBe(200);
    const path = `${BASE}/courses/${id(course)}/preview-as`;

    const before = await clients.viewer.post(path, { contact_id: id(contact) });
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({
      course: {
        visible: false,
        modules: [{ lessons: [{ id: id(lesson), access: 'not_granted', visible: false }] }],
      },
    });
    expect(
      (await clients.owner.post(`${BASE}/contacts/${id(contact)}/tags`, { tag_ids: [id(tag)] }))
        .status,
    ).toBe(200);
    const after = await clients.analyst.post(path, { contact_id: id(contact) });
    expect(after.body).toMatchObject({
      catalog: { courses: [{ id: id(course), title: 'Preview' }] },
      course: {
        visible: true,
        modules: [{ visible: true, lessons: [{ access: 'granted', visible: true }] }],
      },
    });
    expectByRole(await forEachRole((c) => c.post(path, { contact_id: id(contact) })), READERS, 200);
    expect((await clients.owner.post(path, { contact_id: 'missing' })).status).toBe(404);
    expect((await clients.owner.post(path, {})).status).toBe(422);

    // An API key with courses:read alone lacks contacts:read.
    await stepUp(h, clients.owner);
    const onlyCourses = await clients.owner.post('/api/t/acme/api-keys', {
      name: 'courses only',
      scopes: ['courses:read'],
    });
    const both = await clients.owner.post('/api/t/acme/api-keys', {
      name: 'courses+contacts',
      scopes: ['courses:read', 'contacts:read'],
    });
    expect([onlyCourses.status, both.status]).toEqual([201, 201]);
    const asKey = (key: { body: Record<string, unknown> }) => ({
      authorization: `Bearer ${String(key.body['key'])}`,
      origin: '',
    });
    expect(
      (await h.client().post(path, { contact_id: id(contact) }, asKey(onlyCourses))).status,
    ).toBe(403);
    expect((await h.client().get(`${BASE}/courses/${id(course)}`, asKey(onlyCourses))).status).toBe(
      200,
    );
    expect((await h.client().post(path, { contact_id: id(contact) }, asKey(both))).status).toBe(
      200,
    );

    const audit = await h.env.DB.prepare(
      `SELECT details FROM audit_log WHERE action = 'courses.preview_as' AND target = ?`,
    )
      .bind(id(course))
      .all<{ details: string }>();
    expect(audit.results.length).toBeGreaterThanOrEqual(3);
    expect(JSON.parse(audit.results[0]!.details)).toEqual({ contact_id: id(contact) });
  });

  it('answers 422 on invalid input and audits every write', async () => {
    const bad = [
      ['POST', '/courses', { title: '' }],
      ['POST', '/courses', { title: 'X', unknown: 1 }],
      ['POST', '/courses', { title: 'X', locale: 'fr' }],
      ['POST', '/courses', { title: 'X', access: { include: ['ghost'], exclude: [] } }],
      // A partial access object would replace the rules: both lists are required.
      ['POST', '/courses', { title: 'X', access: { match: 'all' } }],
      [
        'POST',
        '/courses',
        {
          title: 'X',
          access: { include: Array.from({ length: 51 }, (_, i) => `t${String(i)}`), exclude: [] },
        },
      ],
      ['POST', '/courses', { title: 'X', description: 'x'.repeat(5001) }],
      ['POST', '/courseEvents', { title: 'X', tag_match_mode: 'some' }],
      ['PUT', '/courseEvents/order', { ids: [] }],
      ['POST', '/courseLessons', { module_id: 'ghost', title: 'X' }],
    ] as const;
    for (const [method, path, body] of bad) {
      const res = await clients.owner.request(method, `${BASE}${path}`, body);
      expect(res.status, `${method} ${path} ${JSON.stringify(body).slice(0, 40)}`).toBe(422);
    }

    const event = await clients.owner.post(`${BASE}/courseEvents`, { title: 'Spring' });
    const course = await clients.owner.post(`${BASE}/courses`, {
      title: 'Photo',
      event_id: id(event),
    });
    const other = await clients.owner.post(`${BASE}/courses`, { title: 'Other' });
    const m1 = await clients.owner.post(`${BASE}/courseModules`, {
      course_id: id(course),
      title: 'M1',
    });
    const m2 = await clients.owner.post(`${BASE}/courseModules`, {
      course_id: id(course),
      title: 'M2',
    });
    const foreign = await clients.owner.post(`${BASE}/courseModules`, {
      course_id: id(other),
      title: 'F',
    });
    const lesson = await clients.owner.post(`${BASE}/courseLessons`, {
      module_id: id(m1),
      title: 'L',
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }],
      },
    });
    expect(lesson.status).toBe(201);

    const cross = await clients.owner.patch(`${BASE}/courseLessons/${id(lesson)}`, {
      module_id: id(foreign),
    });
    expect(cross.status).toBe(422);
    expect(cross.body).toMatchObject({
      error: 'validation_failed',
      details: [{ path: 'module_id', message: 'cross_course_move' }],
    });
    const moved = await clients.owner.patch(`${BASE}/courseLessons/${id(lesson)}`, {
      module_id: id(m2),
    });
    expect(moved.body).toMatchObject({ module_id: id(m2) });

    const reorder = await clients.owner.request(
      'PUT',
      `${BASE}/courses/${id(course)}/modules/order`,
      { ids: [id(m1)] },
    );
    expect(reorder.status).toBe(422);
    const ok = await clients.owner.request('PUT', `${BASE}/courses/${id(course)}/modules/order`, {
      ids: [id(m2), id(m1)],
    });
    expect(ok.body).toEqual({ ids: [id(m2), id(m1)] });
    expect(
      (
        await clients.owner.request('PUT', `${BASE}/courseTranslations/quiz/${id(course)}/it`, {
          title: 'x',
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await clients.owner.request('PUT', `${BASE}/courseTranslations/course/${id(course)}/fr`, {
          title: 'x',
        })
      ).status,
    ).toBe(422);
    const big = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(270_000) }] }],
    };
    expect(
      (await clients.owner.patch(`${BASE}/courseLessons/${id(lesson)}`, { content: big })).status,
    ).toBe(413);

    const copy = await clients.owner.post(`${BASE}/courses/${id(course)}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({
      title: 'Photo (copy)',
      status: 'draft',
      module_count: 2,
      lesson_count: 1,
    });
    expect(
      (await clients.owner.post(`${BASE}/courses/${id(course)}/duplicate`, { title: '' })).status,
    ).toBe(422);
    expect((await clients.owner.delete(`${BASE}/courseEvents/${id(event)}`)).status).toBe(200);
    expect(
      (await clients.owner.get(`${BASE}/courses/${id(course)}`)).body['deleted_at'],
    ).not.toBeNull();
    expect((await clients.owner.post(`${BASE}/courses/${id(course)}/restore`)).status).toBe(409);
    expect((await clients.owner.post(`${BASE}/courseEvents/${id(event)}/restore`)).status).toBe(
      200,
    );
    expect(
      (await clients.owner.get(`${BASE}/courses/${id(course)}`)).body['deleted_at'],
    ).toBeNull();

    const actions = await h.env.DB.prepare(
      `SELECT action FROM audit_log WHERE action LIKE 'courses.%' AND action <> 'courses.preview_as' ORDER BY rowid`,
    ).all<{ action: string }>();
    expect(new Set(actions.results.map((r) => r.action))).toEqual(
      new Set([
        'courses.course_created',
        'courses.module_created',
        'courses.course_published',
        'courses.course_unpublished',
        'courses.translation_saved',
        'courses.lesson_created',
        'courses.lesson_published',
        'courses.event_created',
        'courses.lesson_updated',
        'courses.modules_reordered',
        'courses.course_duplicated',
        'courses.event_deleted',
        'courses.event_restored',
      ]),
    );
  });

  it('publishes every course operation with its permission in the OpenAPI document', async () => {
    const res = await h.client().get('/api/v2/openapi/publishing.json');
    expect(res.status).toBe(200);
    expect((res.body['info'] as { title: string }).title).toContain('courses');
    const paths = res.body['paths'] as Record<string, Record<string, Record<string, unknown>>>;
    const courses = Object.entries(paths).filter(([path]) => /^\/course/.test(path));
    expect(courses.length).toBeGreaterThanOrEqual(20);
    for (const [path, methods] of courses) {
      for (const [method, operation] of Object.entries(methods)) {
        expect(String(operation['x-amable-permission']), `${method} ${path}`).toMatch(
          /^courses:(read|write|publish)$/,
        );
      }
    }
    expect(paths['/courses/{id}/publish']?.['post']?.['x-amable-permission']).toBe(
      'courses:publish',
    );
    expect(paths['/courseLessons/{id}/unpublish']?.['post']?.['x-amable-permission']).toBe(
      'courses:publish',
    );
    expect(paths['/courses/{id}/preview-as']?.['post']).toMatchObject({
      'x-amable-permission': 'courses:read',
      'x-amable-permission-any': ['contacts:read'],
    });
  });

  it('declares exactly the permission of the spec on every course route', async () => {
    // Spec §3 (plus the documented additions: file restore), method + path → permission.
    const R = 'courses:read';
    const W = 'courses:write';
    const P = 'courses:publish';
    const expected: Record<string, string> = {
      'get /courseEvents': R,
      'post /courseEvents': W,
      'put /courseEvents/order': W,
      'get /courseEvents/{id}': R,
      'patch /courseEvents/{id}': W,
      'delete /courseEvents/{id}': W,
      'post /courseEvents/{id}/restore': W,
      'put /courseEvents/{id}/courses/order': W,
      'get /courses': R,
      'post /courses': W,
      'put /courses/order': W,
      'get /courses/{id}': R,
      'patch /courses/{id}': W,
      'delete /courses/{id}': W,
      'post /courses/{id}/restore': W,
      'post /courses/{id}/duplicate': W,
      'post /courses/{id}/publish': P,
      'post /courses/{id}/unpublish': P,
      'get /courses/{id}/outline': R,
      // M8: the trash, page by page.
      'get /courseTrash': R,
      'put /courses/{id}/modules/order': W,
      'post /courses/{id}/preview-as': `${R} + contacts:read`,
      'post /courseModules': W,
      'get /courseModules/{id}': R,
      'patch /courseModules/{id}': W,
      'delete /courseModules/{id}': W,
      'post /courseModules/{id}/restore': W,
      'put /courseModules/{id}/lessons/order': W,
      'post /courseLessons': W,
      'get /courseLessons/{id}': R,
      'patch /courseLessons/{id}': W,
      'delete /courseLessons/{id}': W,
      'post /courseLessons/{id}/restore': W,
      'post /courseLessons/{id}/publish': P,
      'post /courseLessons/{id}/unpublish': P,
      'put /courseTranslations/{entity_kind}/{entity_id}/{locale}': W,
      'delete /courseTranslations/{entity_kind}/{entity_id}/{locale}': W,
      'get /courseLessons/{id}/files': R,
      'post /courseLessons/{id}/files/uploads': W,
      'put /courseLessons/{id}/files/uploads/{upload}/parts/{part}': W,
      'post /courseLessons/{id}/files/uploads/{upload}/complete': W,
      'delete /courseLessons/{id}/files/uploads/{upload}': W,
      'patch /courseLessonFiles/{id}': W,
      'delete /courseLessonFiles/{id}': W,
      'post /courseLessonFiles/{id}/restore': W,
      'get /courseLessonFiles/{id}/content': R,
      'post /courseLessons/{id}/video/uploads': W,
      'put /courseVideos/{id}/uploads/parts/{part}': W,
      'post /courseVideos/{id}/uploads/complete': W,
      'delete /courseVideos/{id}/uploads': W,
      'get /courseVideos/{id}': R,
      'post /courseVideos/{id}/retry': W,
      'post /courseVideos/{id}/retranscode': W,
      'delete /courseVideos/{id}': W,
      'get /courseVideos/{id}/hls/{file}': R,
      'get /courseVideos/{id}/source': R,
      // Agent ingestion: URL imports, signed upload links, small inline files.
      'post /courseLessons/{id}/video/import': W,
      'post /courseLessons/{id}/files/import': W,
      'get /courseLessonFileImports/{id}': R,
      'post /courseLessons/{id}/video/upload-url': W,
      'post /courseLessons/{id}/files/upload-url': W,
      'post /courseLessons/{id}/files/inline': W,
      // Statistics (M5): `+` joins the "any of" list; the export also checks contacts:read inside.
      'get /courses/{id}/students': `${R} + contacts:read`,
      'get /courses/{id}/students/export': `${R} + contacts:export + reports:export`,
      'get /courses/{id}/report': R,
    };
    const res = await h.client().get('/api/v2/openapi/publishing.json');
    const paths = res.body['paths'] as Record<string, Record<string, Record<string, unknown>>>;
    const actual: Record<string, string> = {};
    for (const [path, methods] of Object.entries(paths)) {
      if (!/^\/course/.test(path)) continue;
      for (const [method, operation] of Object.entries(methods)) {
        const any = operation['x-amable-permission-any'] as string[] | undefined;
        actual[`${method} ${path}`] = [
          String(operation['x-amable-permission']),
          ...(any ?? []),
        ].join(' + ');
      }
    }
    expect(actual).toEqual(expected);
  });

  it('refuses publish and unpublish to an API key with courses:read and courses:write only', async () => {
    const owner = clients.owner;
    const course = await owner.post(`${BASE}/courses`, { title: 'Key' });
    const module = await owner.post(`${BASE}/courseModules`, { course_id: id(course), title: 'M' });
    const lesson = await owner.post(`${BASE}/courseLessons`, { module_id: id(module), title: 'L' });
    await stepUp(h, owner);
    const created = await owner.post('/api/t/acme/api-keys', {
      name: 'Courses editor',
      scopes: ['courses:read', 'courses:write'],
    });
    expect(created.status).toBe(201);
    const headers = { authorization: `Bearer ${String(created.body['key'])}` };
    const key = h.client();
    // The key does write: the boundary is the publish permission, not the key itself.
    expect(
      (await key.request('PATCH', `${BASE}/courses/${id(course)}`, { title: 'Edited' }, headers))
        .status,
    ).toBe(200);
    for (const path of [
      `${BASE}/courses/${id(course)}/publish`,
      `${BASE}/courses/${id(course)}/unpublish`,
      `${BASE}/courseLessons/${id(lesson)}/publish`,
      `${BASE}/courseLessons/${id(lesson)}/unpublish`,
    ]) {
      const res = await key.post(path, undefined, headers);
      expect(res.status, path).toBe(403);
      expect(res.body, path).toMatchObject({ missing: ['courses:publish'] });
    }
    expect((await owner.get(`${BASE}/courses/${id(course)}`)).body).toMatchObject({
      title: 'Edited',
      status: 'draft',
    });
  });
});
