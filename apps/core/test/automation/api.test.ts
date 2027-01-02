import type { StepOf, Video } from '@amable/api-types';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AutomationEngine } from '../../src/automation/engine';
import { app } from '../../src/app';
import * as analyticsRuntime from '../../src/analytics/runtime';
import {
  addMember,
  createHarness,
  enableSalesWorkspace,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { doc, edge, fakeEngineNamespace, goal, graph, seq } from './helpers';

const BASE = '/api/v2/t/acme';

let h: Harness;
let owner: TestClient;
let marketer: TestClient;
let sales: TestClient;
let viewer: TestClient;
const sessions = fakeEditSessions();
let tenantId = '';
let ownerId = '';

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
  h.env.EDIT_SESSION = sessions.namespace;
  const acme = await seedTenant(h, 'acme');
  tenantId = acme.id;
  const users = {
    owner: await seedUser(h, { email: 'owner@example.com' }),
    marketer: await seedUser(h, { email: 'marketer@example.com' }),
    sales: await seedUser(h, { email: 'sales@example.com' }),
    viewer: await seedUser(h, { email: 'viewer@example.com' }),
  };
  ownerId = users.owner.id;
  await addMember(h, users.owner.id, acme.id, 'owner');
  await addMember(h, users.marketer.id, acme.id, 'marketer');
  await addMember(h, users.sales.id, acme.id, 'sales');
  await addMember(h, users.viewer.id, acme.id, 'viewer');
  await enableSalesWorkspace(h, acme.id, users.owner.id, [users.sales.id]);
  owner = await login(h, 'owner@example.com');
  marketer = await login(h, 'marketer@example.com');
  sales = await login(h, 'sales@example.com');
  viewer = await login(h, 'viewer@example.com');
});

describe('automation REST v2', () => {
  it('saves and publishes an exact-time delay after validating its scheduling settings', async () => {
    const entry = goal('g', [{ type: 'api', call_name: 'exact-delay-api' }]);
    const step: StepOf<'delay'> = {
      id: 'timer',
      type: 'delay',
      duration: { amount: 1, unit: 'days' },
    };
    const draftWith = (timing: Pick<StepOf<'delay'>, 'window' | 'resume_at'>) =>
      graph([entry, seq('s', [{ ...step, ...timing }])], [edge('g', 's')]);
    const window = { start: '08:00', end: '09:00' };
    const created = await owner.post(`${BASE}/automations`, {
      name: 'Exact delay fixture',
      graph: draftWith({ window }),
    });
    expect(created.status).toBe(201);
    const path = `${BASE}/automations/${created.body['id']}`;
    const save = (draft: ReturnType<typeof graph>, revision = 1) =>
      owner.request('PUT', `${path}/draft`, { revision, graph: draft });

    expect((await save(draftWith({ resume_at: { time: '25:00' } }))).status).toBe(422);
    expect((await save(draftWith({ resume_at: { time: '18:00' }, window }))).status).toBe(422);
    expect(
      (await save(draftWith({ resume_at: { time: '18:00', time_zone: 'Mars/Olympus' } }))).status,
    ).toBe(200);
    expect((await owner.post(`${path}/validate`)).body).toMatchObject({
      valid: false,
      issues: [
        expect.objectContaining({
          code: 'invalid_time_zone',
          path: 'nodes[1].steps[0].resume_at.time_zone',
        }),
      ],
    });

    const canonical = draftWith({ resume_at: { time: '18:00', time_zone: 'tenant' } });
    expect((await save(canonical, 2)).body).toMatchObject({
      draft_revision: 3,
      draft_graph: canonical,
    });
    const published = await owner.post(`${path}/publish`, { expected_revision: 3 });
    expect(published.status).toBe(200);
    const version = published.body['version'] as { id: string; number: number };
    expect((await owner.get(`${path}/versions/${version.id}`)).body).toMatchObject({
      graph: canonical,
      number: 1,
    });
  });

  it('rejects publication when versioned settings change after its candidate was read', async () => {
    const draft = graph(
      [
        goal('entry', [{ type: 'api', call_name: 'settings-revision-fixture' }]),
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('entry', 's')],
    );
    const created = await owner.post(`${BASE}/automations`, {
      name: 'Settings revision fixture',
      graph: draft,
    });
    expect(created.status).toBe(201);
    const path = `${BASE}/automations/${created.body['id']}`;
    expect((await owner.patch(path, { name: 'Renamed fixture' })).body['draft_revision']).toBe(1);

    const get = h.env.ENGINE.get.bind(h.env.ENGINE);
    const intercept = vi.spyOn(h.env.ENGINE, 'get').mockImplementation((...args) => {
      const stub = get(...args);
      return {
        ...stub,
        automation: async (...args: Parameters<typeof stub.automation>) => {
          if (args[1] === 'automations.publish') {
            const changed = await owner.patch(path, { settings: { reentry: 'multiple' } });
            expect(changed.status).toBe(200);
          }
          return stub.automation(...args);
        },
      } as typeof stub;
    });
    try {
      expect((await owner.post(`${path}/publish`, { expected_revision: 1 })).status).toBe(409);
    } finally {
      intercept.mockRestore();
    }
    expect((await owner.get(`${path}/versions`)).body).toEqual({ data: [] });
    const unchanged = await owner.patch(path, { settings: { reentry: 'multiple' } });
    expect(unchanged.body).toMatchObject({ draft_revision: 2, settings: { reentry: 'multiple' } });
    expect((await owner.post(`${path}/publish`, { expected_revision: 2 })).body).toMatchObject({
      version: { number: 1, settings: { reentry: 'multiple' } },
    });
  });

  it('rejects a stale publication revision without publishing the replacement draft', async () => {
    const draft = graph(
      [
        goal('entry', [{ type: 'api', call_name: 'revision-fixture' }]),
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('entry', 's')],
    );
    const created = await owner.post(`${BASE}/automations`, {
      name: 'Revision fixture',
      graph: draft,
    });
    expect(created.status).toBe(201);
    const path = `${BASE}/automations/${created.body['id']}`;
    const checked = await owner.post(`${path}/validate`);
    expect(checked.body).toMatchObject({ valid: true, draft_revision: 1 });
    const replacement = {
      ...draft,
      nodes: [draft.nodes[0], { ...draft.nodes[1], label: 'New draft' }],
    };
    const saved = await owner.request('PUT', `${path}/draft`, { revision: 1, graph: replacement });
    expect(saved.status).toBe(200);
    expect(
      (await owner.post(`${path}/publish`, { expected_revision: checked.body['draft_revision'] }))
        .status,
    ).toBe(409);
    expect((await owner.get(path)).body).toMatchObject({
      status: 'draft',
      published_version: null,
    });
    expect((await owner.get(`${path}/versions`)).body).toEqual({ data: [] });
    expect((await owner.post(`${path}/publish`, { expected_revision: 2 })).status).toBe(200);
    expect((await owner.request('POST', `${path}/publish`)).status).toBe(200);
  });

  it('requires sensitive read for historical filters that become active on publication', async () => {
    const field = 'pinned_private_fixture';
    expect(
      (
        await owner.post(`${BASE}/customFields/contacts`, {
          key: field,
          label: 'Pinned private fixture',
          type: 'TEXT',
          sensitive: true,
        })
      ).status,
    ).toBe(201);
    const entry = goal('entry', [{ type: 'api', call_name: 'pinned-filter-fixture' }]);
    const prepare = seq('prepare', [
      { id: 'timer', type: 'delay', duration: { amount: 1, unit: 'hours' } },
    ]);
    const finish = seq('finish', [{ id: 'end', type: 'end' }]);
    const draft = graph(
      [
        entry,
        prepare,
        {
          id: 'decision',
          type: 'decision',
          position: { x: 0, y: 0 },
          branches: [
            {
              id: 'matches',
              filter: {
                type: 'group',
                op: 'and',
                conditions: [
                  {
                    type: 'field',
                    field: `custom.${field}`,
                    operator: 'equals',
                    value: 'synthetic-filter-value',
                  },
                ],
              },
            },
          ],
        },
        finish,
      ],
      [
        edge('entry', 'prepare'),
        edge('prepare', 'decision'),
        edge('decision', 'finish', 'matches'),
        edge('decision', 'finish', 'default'),
      ],
    );
    const made = await owner.post(`${BASE}/automations`, {
      name: 'Historical filter fixture',
      graph: draft,
    });
    expect(made.status).toBe(201);
    const path = `${BASE}/automations/${made.body['id']}`;
    expect((await owner.post(`${path}/publish`)).status).toBe(200);
    const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Historical fixture' });
    const enrolled = await owner.post(`${path}/enrollments`, {
      contact_id: contact.body['id'],
      node_id: 'prepare',
    });
    expect(enrolled.status).toBe(201);
    expect((await owner.post(`${path}/unpublish`)).status).toBe(200);
    expect(
      (
        await owner.request('PUT', `${path}/draft`, {
          revision: 1,
          graph: graph([entry, finish], [edge('entry', 'finish')]),
        })
      ).status,
    ).toBe(200);

    await stepUp(h, owner);
    const publish = async (scopes: string[]) => {
      const key = await owner.post('/api/t/acme/api-keys', {
        name: 'Historical filter fixture',
        scopes,
      });
      expect(key.status).toBe(201);
      return h.client().post(
        `${path}/publish`,
        { expected_revision: 2 },
        {
          authorization: `Bearer ${String(key.body['key'])}`,
        },
      );
    };
    const denied = await publish(['automations:publish']);
    expect(denied).toMatchObject({ status: 422, body: { error: 'validation_failed' } });
    expect(JSON.stringify(denied.body)).toContain('Unknown or unavailable contact filter field.');
    expect(JSON.stringify(denied.body)).not.toContain(field);
    expect(JSON.stringify(denied.body)).not.toContain('synthetic-filter-value');
    expect((await owner.get(path)).body).toMatchObject({ status: 'inactive' });
    expect((await owner.get(`${path}/versions`)).body['data']).toHaveLength(1);
    const enrollmentPath = `${path}/enrollments/${enrolled.body['id']}`;
    expect((await owner.get(enrollmentPath)).body['positions']).toEqual([
      expect.objectContaining({ status: 'suspended' }),
    ]);
    expect((await publish(['automations:publish', 'contacts:read_sensitive'])).status).toBe(200);
    expect((await owner.get(enrollmentPath)).body['positions']).toEqual([
      expect.objectContaining({ status: 'scheduled' }),
    ]);
  });

  it('creates, saves, publishes and reports through the API with per-role permissions', async () => {
    const tag = await owner.post(`${BASE}/tags`, { name: 'Lead' });
    const tagId = String(tag.body['id']);
    const created = await marketer.post(`${BASE}/automations`, { name: 'Welcome' });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    expect(created.body['status']).toBe('draft');

    expect((await viewer.get(`${BASE}/automations`)).status).toBe(200);
    expect((await viewer.post(`${BASE}/automations`, { name: 'x' })).status).toBe(403);

    const draft = graph(
      [
        goal('g', [{ type: 'tag_applied', tag_ids: [tagId] }]),
        goal('api', [{ type: 'api', call_name: 'signup' }]),
        seq('s', []),
      ],
      [edge('g', 's'), edge('api', 's')],
    );
    const saved = await marketer.request('PUT', `${BASE}/automations/${id}/draft`, {
      graph: draft,
      revision: 1,
    });
    expect(saved.status).toBe(200);
    expect(saved.body['draft_revision']).toBe(2);
    const stale = await marketer.request('PUT', `${BASE}/automations/${id}/draft`, {
      graph: draft,
      revision: 1,
    });
    expect(stale.status).toBe(409);
    const strict = await marketer.request('PUT', `${BASE}/automations/${id}/draft`, {
      graph: { ...draft, extra: 1 },
      revision: 2,
    });
    expect(strict.status).toBe(422);

    expect((await sales.post(`${BASE}/automations/${id}/publish`)).status).toBe(403);
    const published = await marketer.post(`${BASE}/automations/${id}/publish`);
    expect(published.status).toBe(200);
    expect(published.body['automation']).toMatchObject({
      status: 'active',
      has_unpublished_changes: false,
    });

    const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Ada' });
    const contactId = String(contact.body['id']);
    expect(
      (await viewer.post(`${BASE}/automationGoals/signup/trigger`, { contact_id: contactId }))
        .status,
    ).toBe(403);
    expect(
      (await sales.post(`${BASE}/automationGoals/signup/trigger`, { contact_id: contactId }))
        .status,
    ).toBe(403);
    const fired = await marketer.post(`${BASE}/automationGoals/signup/trigger`, {
      contact_id: contactId,
    });
    expect(fired.status).toBe(200);
    expect(fired.body['matched']).toEqual([{ automation_id: id, node_id: 'api' }]);

    const enrollments = await viewer.get(`${BASE}/automations/${id}/enrollments`);
    expect(enrollments.status).toBe(200);
    expect(enrollments.body['data']).toEqual([
      expect.objectContaining({
        contact_id: contactId,
        status: 'active',
        positions: [expect.objectContaining({ node_id: 's', status: 'scheduled' })],
      }),
    ]);
    const stats = await viewer.get(`${BASE}/automations/${id}/stats`);
    expect(stats.body['nodes']).toEqual(
      expect.arrayContaining([expect.objectContaining({ node_id: 'api', entered: 1 })]),
    );

    expect((await marketer.delete(`${BASE}/automations/${id}`)).status).toBe(409);
    expect((await marketer.post(`${BASE}/automations/${id}/unpublish`)).status).toBe(200);
    expect((await marketer.delete(`${BASE}/automations/${id}`)).status).toBe(200);
    expect((await viewer.get(`${BASE}/automations/${id}`)).status).toBe(404);
  });

  it('rejects publishing an invalid draft with the validation issues', async () => {
    const created = await marketer.post(`${BASE}/automations`, {
      name: 'Broken',
      graph: graph([seq('s', [])], []),
    });
    const res = await marketer.post(`${BASE}/automations/${String(created.body['id'])}/publish`);
    expect(res.status).toBe(422);
    expect(res.body['error']).toBe('validation_failed');
    expect(JSON.stringify(res.body['details'])).toContain('no_entry_goal');
  });

  it('validates inline and saved graphs with the same effects and leaves the draft unchanged', async () => {
    const draft = graph(
      [
        goal('entry', [{ type: 'api', call_name: 'validation-fixture' }]),
        seq('sequence', [{ id: 'mail', type: 'send_email', subject: 'Fixture', body: doc }]),
      ],
      [edge('entry', 'sequence')],
    );
    const created = await marketer.post(`${BASE}/automations`, {
      name: 'Validation',
      graph: draft,
    });
    expect(created.status).toBe(201);
    const base = `${BASE}/automations/${String(created.body['id'])}`;

    const inline = await viewer.post(`${BASE}/automations/validate`, { graph: draft });
    expect(inline.status).toBe(200);
    expect(inline.body).toEqual({
      valid: true,
      issues: [],
      effects: [
        {
          kind: 'outbound',
          node_id: 'sequence',
          step_id: 'mail',
          step_type: 'send_email',
          summary: expect.any(String),
        },
      ],
    });
    const saved = await viewer.post(`${base}/validate`);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ ...inline.body, draft_revision: 1 });
    expect((await viewer.get(base)).body).toMatchObject({
      status: 'draft',
      draft_revision: 1,
      draft_graph: draft,
    });

    const header = { 'idempotency-key': 'validation-fixture' };
    const valid = await viewer.request(
      'POST',
      `${BASE}/automations/validate`,
      { graph: draft },
      header,
    );
    const invalid = await viewer.request(
      'POST',
      `${BASE}/automations/validate`,
      { graph: graph([], []) },
      header,
    );
    expect(valid.body['valid']).toBe(true);
    expect(invalid).toMatchObject({ status: 200, body: { valid: false } });

    const denied = await h.client().post(`${BASE}/automations/validate`, { graph: draft });
    expect(denied.status).toBe(401);
  });

  it('skips the outbox and analytics kicks on successful validation', async () => {
    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Validation fixture',
      scopes: ['automations:read'],
    });
    expect(key.status).toBe(201);
    const sync = vi.spyOn(analyticsRuntime, 'runTenantSync').mockResolvedValue(null);
    const kick = vi.fn().mockResolvedValue(undefined);
    const engine = h.env.ENGINE;
    const getEngine = engine.get.bind(engine);
    const lookup = vi
      .spyOn(engine, 'get')
      .mockImplementation((id, options) => Object.assign(getEngine(id, options), { kick }));
    const env = { ...h.env, ANALYTICS: {} as Harness['env']['ANALYTICS'] };
    const pending: Promise<unknown>[] = [];
    const executionCtx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) };
    try {
      const response = await app.request(
        `http://localhost${BASE}/automations/validate`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${String(key.body['key'])}`,
            'content-type': 'application/json',
            'idempotency-key': 'dry-run',
          },
          body: JSON.stringify({ graph: graph([], []) }),
        },
        env,
        executionCtx as unknown as ExecutionContext,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ valid: false });
      expect(sync).not.toHaveBeenCalled();
      expect(kick).not.toHaveBeenCalled();
    } finally {
      await Promise.all(pending);
      lookup.mockRestore();
      sync.mockRestore();
    }
  });

  it('rejects publishing a decision whose filter cannot compile', async () => {
    const draft = graph(
      [
        goal('g', [{ type: 'api', call_name: 'invalid-decision' }]),
        {
          id: 'd',
          type: 'decision',
          position: { x: 0, y: 0 },
          branches: [
            {
              id: 'high',
              filter: {
                type: 'group',
                op: 'and',
                conditions: [
                  { type: 'field', field: 'unknown_fixture_field', operator: 'gte', value: 10 },
                ],
              },
            },
          ],
        },
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('g', 'd'), edge('d', 's', 'high'), edge('d', 's', 'default')],
    );
    const created = await marketer.post(`${BASE}/automations`, {
      name: 'Invalid branch',
      graph: draft,
    });
    expect(created.status).toBe(201);
    const base = `${BASE}/automations/${String(created.body['id'])}`;
    const result = await marketer.post(`${base}/publish`);
    expect(result).toMatchObject({
      status: 422,
      body: {
        error: 'validation_failed',
        details: [
          {
            path: 'nodes[1].branches[0].filter.conditions[0].field',
            message: expect.stringContaining('invalid_filter'),
          },
        ],
      },
    });
    expect((await marketer.get(base)).body).toMatchObject({ status: 'draft', draft_revision: 1 });
    expect((await marketer.post(`${base}/validate`)).body['issues']).toEqual([
      expect.objectContaining({ code: 'invalid_filter', severity: 'error' }),
    ]);
  });

  it('requires sensitive read permission for a standard key to publish a sensitive filter', async () => {
    const field = await owner.post(`${BASE}/customFields/contacts`, {
      key: 'confidential_reference',
      label: 'Confidential reference',
      type: 'TEXT',
      sensitive: true,
    });
    expect(field.status).toBe(201);
    const draft = graph(
      [
        goal('g', [{ type: 'api', call_name: 'sensitive-filter-fixture' }]),
        {
          id: 'd',
          type: 'decision',
          position: { x: 0, y: 0 },
          branches: [
            {
              id: 'matches',
              filter: {
                type: 'group',
                op: 'and',
                conditions: [
                  {
                    type: 'field',
                    field: 'custom.confidential_reference',
                    operator: 'equals',
                    value: 'fixture',
                  },
                ],
              },
            },
          ],
        },
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('g', 'd'), edge('d', 's', 'matches'), edge('d', 's', 'default')],
    );
    const created = await owner.post(`${BASE}/automations`, {
      name: 'Sensitive filter',
      graph: draft,
    });
    expect(created.status).toBe(201);
    await stepUp(h, owner);
    const publish = async (scopes: string[]) => {
      const key = await owner.post('/api/t/acme/api-keys', { name: 'Publish fixture', scopes });
      expect(key.status).toBe(201);
      return h
        .client()
        .post(`${BASE}/automations/${String(created.body['id'])}/publish`, undefined, {
          authorization: `Bearer ${String(key.body['key'])}`,
        });
    };
    const denied = await publish(['automations:publish']);
    expect(denied).toMatchObject({ status: 422, body: { error: 'validation_failed' } });
    expect(JSON.stringify(denied.body)).not.toContain('confidential_reference');
    expect(
      (await owner.get(`${BASE}/automations/${String(created.body['id'])}`)).body,
    ).toMatchObject({ status: 'draft' });
    expect(await publish(['automations:publish', 'contacts:read_sensitive'])).toMatchObject({
      status: 200,
      body: { automation: { status: 'active' } },
    });
  });

  it('checks analytics references against the workspace index without opening site processes', async () => {
    const currentSite = 'st_aaaaaaaaaaaaaaaaaaaa';
    const missingSite = 'st_bbbbbbbbbbbbbbbbbbbb';
    const indexList = vi.fn(async () => [currentSite]);
    const get = vi.fn((name: string) => ({
      indexList,
      getSite: async () =>
        name === `site:${currentSite}`
          ? { site: { id: currentSite }, tenantId, deleted: false }
          : null,
    }));
    const previousAnalytics = h.env.ANALYTICS;
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get,
    } as unknown as typeof previousAnalytics;
    try {
      const draft = graph(
        [
          goal('g', [
            { type: 'web_goal', site_id: currentSite, goal_name: 'fixture' },
            { type: 'web_goal', site_id: missingSite, goal_name: 'fixture' },
          ]),
          seq('s', [{ id: 'end', type: 'end' }]),
        ],
        [edge('g', 's')],
      );
      const result = await owner.post(`${BASE}/automations/validate`, { graph: draft });
      expect(result).toMatchObject({
        status: 200,
        body: {
          valid: true,
          issues: [{ code: 'unknown_reference', path: 'nodes[0].triggers[1].site_id' }],
        },
      });
      expect(get.mock.calls).toEqual([[`tenant:${tenantId}`]]);
      expect(indexList).toHaveBeenCalledTimes(1);
    } finally {
      h.env.ANALYTICS = previousAnalytics;
    }
  });

  it('reports missing tags and self-triggering steps without blocking publication', async () => {
    const draft = graph(
      [
        goal('g', [{ type: 'tag_applied', tag_ids: ['fixture-missing'] }]),
        seq('s', [{ id: 'tag', type: 'apply_tag', tag_ids: ['fixture-missing'] }]),
      ],
      [edge('g', 's')],
    );
    const created = await marketer.post(`${BASE}/automations`, {
      name: 'Warnings',
      graph: draft,
      settings: { reentry: 'multiple' },
    });
    expect(created.status).toBe(201);
    const base = `${BASE}/automations/${String(created.body['id'])}`;
    const result = await marketer.post(`${base}/publish`);
    expect(result.status).toBe(200);
    expect(result.body['issues']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'warning',
          code: 'unknown_reference',
          message: expect.stringContaining('fixture-missing'),
        }),
        expect.objectContaining({ severity: 'warning', code: 'self_trigger' }),
      ]),
    );
  });

  it('reports unknown courses and lessons of course triggers to course readers only', async () => {
    const course = await owner.post(`${BASE}/courses`, { title: 'Reference fixture' });
    expect(course.status).toBe(201);
    const courseId = String(course.body['id']);
    const draft = graph(
      [
        goal('g', [
          { type: 'course_started', course_ids: [courseId, 'missing-course'] },
          { type: 'lesson_completed', course_ids: [courseId], lesson_ids: ['missing-lesson'] },
          { type: 'lesson_published', course_ids: [courseId] },
        ]),
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('g', 's')],
    );
    expect(await owner.post(`${BASE}/automations/validate`, { graph: draft })).toMatchObject({
      status: 200,
      body: {
        valid: true,
        issues: [
          {
            code: 'unknown_reference',
            path: 'nodes[0].triggers[0].course_ids[1]',
            message: 'course missing-course does not exist in this workspace',
          },
          { code: 'unknown_reference', path: 'nodes[0].triggers[1].lesson_ids[0]' },
        ],
      },
    });
    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Automations without courses',
      scopes: ['automations:read'],
    });
    expect(key.status).toBe(201);
    const blind = await h
      .client()
      .post(
        `${BASE}/automations/validate`,
        { graph: draft },
        { authorization: `Bearer ${String(key.body['key'])}` },
      );
    expect(blind).toMatchObject({ status: 200, body: { valid: true, issues: [] } });
  });

  it('reports unknown and deleted videos, moments and calls to action to video readers only', async () => {
    const create = async (name: string) => {
      const { status, body } = await owner.post(`${BASE}/videos`, {
        name,
        definition: {
          moments: [{ name: 'Offer', at_s: 60 }],
          ctas: [
            {
              label: 'Buy',
              type: 'button',
              start_s: 60,
              button: { text: 'Buy', url: 'https://a.example.com' },
            },
          ],
        },
      });
      expect(status).toBe(201);
      const video = body as unknown as Video;
      return {
        id: video.id,
        moment: video.definition.moments[0]?.id ?? '',
        cta: video.definition.ctas[0]?.id ?? '',
      };
    };
    const live = await create('Live');
    const gone = await create('Deleted');
    expect((await owner.delete(`${BASE}/videos/${gone.id}`)).status).toBe(200);
    const draft = graph(
      [
        goal('g', [
          { type: 'video_played', video_ids: [live.id, 'missing-video'] },
          {
            type: 'video_moment_reached',
            video_ids: [live.id],
            moment_ids: [live.moment, 'missing-moment', gone.moment],
          },
          { type: 'video_cta_clicked', cta_ids: [live.cta, 'missing-cta'] },
          { type: 'video_percent_reached', percent: 75, video_ids: [gone.id] },
          { type: 'video_completed' },
        ]),
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('g', 's')],
    );
    const seen = await owner.post(`${BASE}/automations/validate`, { graph: draft });
    expect(seen).toMatchObject({ status: 200, body: { valid: true } });
    const issues = seen.body['issues'] as Array<{ code: string; path: string }>;
    expect(issues.every(({ code }) => code === 'unknown_reference')).toBe(true);
    expect(issues.map(({ path }) => path).sort()).toEqual([
      'nodes[0].triggers[0].video_ids[1]',
      'nodes[0].triggers[1].moment_ids[1]',
      'nodes[0].triggers[1].moment_ids[2]',
      'nodes[0].triggers[2].cta_ids[1]',
      'nodes[0].triggers[3].video_ids[0]',
    ]);
    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Automations without videos',
      scopes: ['automations:read'],
    });
    expect(key.status).toBe(201);
    const blind = await h
      .client()
      .post(
        `${BASE}/automations/validate`,
        { graph: draft },
        { authorization: `Bearer ${String(key.body['key'])}` },
      );
    expect(blind).toMatchObject({ status: 200, body: { valid: true, issues: [] } });
  });

  it('limits inline and saved preview diagnostics to the caller’s read scopes', async () => {
    const draft = graph(
      [
        goal('g', [{ type: 'api', call_name: 'visible-fixture' }]),
        seq('s', [
          { id: 'signature', type: 'send_signature_request', template_id: 'signature-fixture' },
          {
            id: 'action',
            type: 'app_action',
            app_id: 'fixture-app',
            action_key: 'echo',
            input: {},
          },
        ]),
      ],
      [edge('g', 's')],
    );
    const created = await owner.post(`${BASE}/automations`, {
      name: 'Preview diagnostics',
      graph: draft,
    });
    expect(created.status).toBe(201);
    await stepUp(h, owner);
    const reader = await owner.post('/api/t/acme/api-keys', {
      name: 'Read-only fixture',
      scopes: ['automations:read'],
    });
    expect(reader.status).toBe(201);
    const headers = { authorization: `Bearer ${String(reader.body['key'])}` };
    const url = `${BASE}/automations/${String(created.body['id'])}`;
    const inline = await h.client().post(`${BASE}/automations/validate`, { graph: draft }, headers);
    expect(inline).toMatchObject({ status: 200, body: { valid: true, issues: [] } });
    const saved = await h.client().post(url + '/validate', {}, headers);
    expect(saved).toMatchObject({ status: 200, body: { valid: true, issues: [] } });
    const full = await owner.post(url + '/validate');
    expect(full).toMatchObject({
      status: 200,
      body: {
        valid: false,
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'unknown_signature_template' }),
          expect.objectContaining({ code: 'app_not_installed' }),
        ]),
      },
    });
    expect((await owner.post(url + '/publish')).status).toBe(422);
  });

  it('limits save-response catalog diagnostics to the caller’s read scopes', async () => {
    const draft = graph(
      [
        goal('g', [{ type: 'api', call_name: 'catalog-fixture' }]),
        seq('s', [
          { id: 'signature', type: 'send_signature_request', template_id: 'signature-fixture' },
          {
            id: 'action',
            type: 'app_action',
            app_id: 'fixture-app',
            action_key: 'echo',
            input: {},
          },
        ]),
      ],
      [edge('g', 's')],
    );
    const created = await owner.post(`${BASE}/automations`, { name: 'Catalog test' });
    expect(created.status).toBe(201);
    await stepUp(h, owner);
    const writer = await owner.post('/api/t/acme/api-keys', {
      name: 'Write-only fixture',
      scopes: ['automations:write'],
    });
    expect(writer.status).toBe(201);
    const url = `${BASE}/automations/${String(created.body['id'])}`;
    const written = await h.client().request(
      'PUT',
      url + '/draft?fields=validation',
      { revision: 1, graph: draft },
      {
        authorization: `Bearer ${String(writer.body['key'])}`,
      },
    );
    expect(written).toMatchObject({
      status: 200,
      body: { draft_revision: 2, valid: true, issues: [] },
    });
    const scoped = await owner.request('PUT', url + '/draft?fields=validation', {
      revision: 2,
      graph: draft,
    });
    expect(scoped).toMatchObject({
      status: 200,
      body: {
        draft_revision: 3,
        valid: false,
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'unknown_signature_template' }),
          expect.objectContaining({ code: 'app_not_installed' }),
        ]),
      },
    });
    expect((await owner.post(url + '/publish')).status).toBe(422);
  });

  it('only settings managers change the tenant time zone', async () => {
    expect(
      (await marketer.request('PUT', `${BASE}/automationSettings`, { time_zone: 'Europe/Rome' }))
        .status,
    ).toBe(403);
    const res = await owner.request('PUT', `${BASE}/automationSettings`, {
      time_zone: 'Europe/Rome',
    });
    expect(res.body).toEqual({ time_zone: 'Europe/Rome' });
    expect((await viewer.get(`${BASE}/automationSettings`)).body).toEqual({
      time_zone: 'Europe/Rome',
    });
  });

  it('reveals and rotates the HTTP signing secret only after a step-up (sessions); API keys pass', async () => {
    const created = await marketer.post(`${BASE}/automations`, { name: 'Signed' });
    const id = String(created.body['id']);
    h.clock.advance(10 * 60_000);
    const stale = await marketer.get(`${BASE}/automations/${id}/signing-secret`);
    expect(stale.status).toBe(403);
    expect(stale.body['error']).toBe('step_up_required');
    expect(
      (await marketer.post(`${BASE}/automations/${id}/signing-secret/rotate`)).body['error'],
    ).toBe('step_up_required');
    await stepUp(h, marketer);
    const revealed = await marketer.get(`${BASE}/automations/${id}/signing-secret`);
    expect(revealed.status).toBe(200);
    const rotated = await marketer.post(`${BASE}/automations/${id}/signing-secret/rotate`);
    expect(rotated.status).toBe(200);
    expect(rotated.body['secret']).not.toBe(revealed.body['secret']);

    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'ci',
      scopes: ['automations:publish'],
    });
    expect(key.status).toBe(201);
    h.clock.advance(10 * 60_000);
    const viaKey = await h
      .client()
      .request('GET', `${BASE}/automations/${id}/signing-secret`, undefined, {
        authorization: `Bearer ${String(key.body['key'])}`,
      });
    expect(viaKey.status).toBe(200);
  });

  it('keeps the automation read-only for everyone but the edit lock holder', async () => {
    const created = await marketer.post(`${BASE}/automations`, { name: 'Shared' });
    const id = String(created.body['id']);
    const lock = `${tenantId}:automations:${id}`;
    sessions.hold(lock, ownerId, 'Owner');
    const draft = graph(
      [goal('g', [{ type: 'api', call_name: 'shared' }]), seq('s', [])],
      [edge('g', 's')],
    );

    const blocked = [
      await marketer.request('PUT', `${BASE}/automations/${id}/draft`, {
        graph: draft,
        revision: 1,
      }),
      await marketer.patch(`${BASE}/automations/${id}`, { name: 'Renamed' }),
      await marketer.post(`${BASE}/automations/${id}/publish`),
      await marketer.post(`${BASE}/automations/${id}/unpublish`),
      await marketer.delete(`${BASE}/automations/${id}`),
    ];
    for (const res of blocked)
      expect(res).toMatchObject({ status: 423, body: { error: 'locked' } });
    expect((await marketer.get(`${BASE}/automations/${id}`)).status).toBe(200);
    expect((await marketer.post(`${BASE}/automations/${id}/validate`)).status).toBe(200);
    const status = await viewer.get(`${BASE}/automations/${id}/lock/status`);
    expect(status.body).toMatchObject({
      holder: { user_id: ownerId, user_name: 'Owner' },
      role: 'waiting',
      waiting: 0,
    });

    const saved = await owner.request('PUT', `${BASE}/automations/${id}/draft`, {
      graph: draft,
      revision: 1,
    });
    expect(saved.status).toBe(200);
    expect((await owner.post(`${BASE}/automations/${id}/publish`)).status).toBe(200);

    sessions.release(lock);
    expect((await marketer.patch(`${BASE}/automations/${id}`, { name: 'Renamed' })).status).toBe(
      200,
    );
  });

  it('forwards the automation lock WebSocket with its kind and takeover permission', async () => {
    const created = await marketer.post(`${BASE}/automations`, { name: 'Socket' });
    const id = String(created.body['id']);
    expect(
      (await viewer.get(`${BASE}/automations/${id}/lock`, { upgrade: 'websocket' })).status,
    ).toBe(403);
    const res = await marketer.get(`${BASE}/automations/${id}/lock`, { upgrade: 'websocket' });
    expect(res.status).toBe(200);
    const headers = sessions.forwarded.at(-1);
    expect(headers?.get('x-amable-lock-kind')).toBe('automations');
    expect(headers?.get('x-amable-lock-resource-id')).toBe(id);
    expect(headers?.get('x-amable-lock-takeover-permission')).toBe('automations:publish');
    expect(headers?.get('x-amable-can-takeover')).toBe('1');
    expect(
      (await marketer.get(`${BASE}/automations/missing/lock`, { upgrade: 'websocket' })).status,
    ).toBe(404);
  });

  it('documents every automation route with its permission', async () => {
    const res = await h.client().get('/api/v2/openapi.json');
    const paths = res.body['paths'] as Record<string, Record<string, Record<string, unknown>>>;
    const automation = Object.entries(paths).filter(([path]) => path.includes('utomation'));
    expect(automation.length).toBeGreaterThanOrEqual(15);
    for (const [, operations] of automation) {
      for (const operation of Object.values(operations)) {
        expect(String(operation['x-amable-permission'])).toMatch(/^(automations|settings):/);
      }
    }
  });
});


it('passes an actor-scoped digest from manual enrollment HTTP requests and replays the original response', async () => {
  const created = await owner.post(`${BASE}/automations`, {
    name: 'Manual lineage',
    graph: graph(
      [
        goal('g', [{ type: 'api', call_name: 'manual-lineage' }]),
        seq('s', [{ id: 'delay', type: 'delay', duration: { amount: 1, unit: 'days' } }]),
      ],
      [edge('g', 's')],
    ),
  });
  const path = `${BASE}/automations/${created.body.id}`;
  expect((await owner.post(path + '/publish')).status).toBe(200);
  const contact = (await owner.post(BASE + '/contacts', { given_name: 'Manual test' })).body.id;
  const spy = vi.spyOn(AutomationEngine.prototype, 'enrollContact');
  try {
    const headers = { 'Idempotency-Key': 'fixture-lineage-manual' };
    const input = { contact_id: contact, node_id: 's' };
    const one = await owner.request('POST', path + '/enrollments', input, headers);
    expect(one.status).toBe(201);
    expect((await owner.request('POST', path + '/enrollments', input, headers)).body.id).toBe(
      one.body.id,
    );
    expect((await owner.request('DELETE', path + '/contacts/' + contact)).status).toBe(200);
    expect((await marketer.request('POST', path + '/enrollments', input, headers)).status).toBe(
      201,
    );
    expect(spy).toHaveBeenCalledTimes(2);
    const digests = spy.mock.calls.map(([request]) => request.idempotencyDigest);
    expect(digests).toHaveLength(2);
    expect(digests[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(digests[0]).not.toBe(digests[1]);
  } finally {
    spy.mockRestore();
  }
});
