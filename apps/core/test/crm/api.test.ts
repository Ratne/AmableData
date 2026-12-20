import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeTenantDbNamespace } from './helpers';

const BASE = '/api/v2/t/acme';

let h: Harness;
let owner: TestClient;
let viewer: TestClient;
let sales: TestClient;
let otherSales: TestClient;
let salesUserId: string;
let otherSalesUserId: string;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const acme = await seedTenant(h, 'acme');
  const other = await seedTenant(h, 'other');
  const o = await seedUser(h, { email: 'owner@example.com' });
  const v = await seedUser(h, { email: 'viewer@example.com' });
  const s = await seedUser(h, { email: 'sales@example.com' });
  const s2 = await seedUser(h, { email: 'sales-two@example.com' });
  const stranger = await seedUser(h, { email: 'stranger@example.com' });
  await addMember(h, o.id, acme.id, 'owner');
  await addMember(h, v.id, acme.id, 'viewer');
  await addMember(h, s.id, acme.id, 'sales');
  await addMember(h, s2.id, acme.id, 'sales');
  await addMember(h, stranger.id, other.id, 'owner');
  owner = await login(h, 'owner@example.com');
  viewer = await login(h, 'viewer@example.com');
  sales = await login(h, 'sales@example.com');
  otherSales = await login(h, 'sales-two@example.com');
  salesUserId = s.id;
  otherSalesUserId = s2.id;
});

describe('REST v2 access control', () => {
  it('lists workspace members with email only for callers with users:manage', async () => {
    await stepUp(h, owner);
    const makeKey = async (scopes: string[]) => {
      const key = await owner.post('/api/t/acme/api-keys', { name: 'Directory test', scopes });
      expect(key.status).toBe(201);
      return { authorization: `Bearer ${String(key.body['key'])}` };
    };
    const client = h.client();
    const scoped = await makeKey(['contacts:read']);
    const manager = await makeKey(['contacts:read', 'users:manage']);
    const unrelated = await makeKey(['tasks:read']);
    const response = await client.get(`${BASE}/members`, scoped);
    expect(response.status).toBe(200);
    expect(response.body['data']).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: null, role: 'owner' })]),
    );
    expect(response.body['data']).toHaveLength(4);
    expect(JSON.stringify(response.body)).not.toMatch(/email|example\.com/);
    const managed = await client.get(`${BASE}/members`, manager);
    expect(managed.body['data']).toEqual(
      expect.arrayContaining([expect.objectContaining({ email: 'owner@example.com', name: null })]),
    );
    expect((await client.get(`${BASE}/members`, unrelated)).status).toBe(403);
    expect((await client.get('/api/v2/t/other/members', scoped)).status).toBe(404);
    const { body } = await client.get('/api/v2/openapi.json');
    expect(body['paths']).toMatchObject({
      '/members': { get: { 'x-amable-permission': 'contacts:read' } },
    });
  });

  it('publishes the search field values and options in REST and OpenAPI', async () => {
    const created = await owner.post(`${BASE}/customFields/orders`, {
      key: 'warehouse',
      type: 'DROPDOWN',
      label: 'Warehouse',
      options: [{ value: 'north', label: 'North' }],
    });
    expect(created.status).toBe(201);
    const response = await viewer.get(`${BASE}/search/fields?entity=order`);
    expect(response.status).toBe(200);
    expect(response.body['data']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'status', values: expect.arrayContaining(['paid']) }),
        expect.objectContaining({
          field: 'custom.warehouse',
          options: [{ value: 'north', label: 'North' }],
          values: ['north'],
        }),
      ]),
    );
    const { body } = await h.client().get('/api/v2/openapi.json');
    expect(body['paths']).toMatchObject({
      '/search/fields': {
        get: {
          responses: {
            200: {
              content: {
                'application/json': {
                  schema: {
                    properties: { data: { items: { properties: { values: {}, options: {} } } } },
                  },
                },
              },
            },
          },
        },
      },
    });
  });

  it('requires authentication', async () => {
    const res = await h.client().get(`${BASE}/contacts`);
    expect(res.status).toBe(401);
  });

  it('hides tenants the caller is not a member of (no enumeration)', async () => {
    const res = await owner.get('/api/v2/t/other/contacts');
    expect(res.status).toBe(404);
    expect(res.body['error']).toBe('tenant_not_found');
  });

  it('enforces per-route permissions by role', async () => {
    expect((await viewer.get(`${BASE}/contacts`)).status).toBe(200);
    const denied = await viewer.post(`${BASE}/contacts`, { given_name: 'Nope' });
    expect(denied.status).toBe(403);
    expect(denied.body['error']).toBe('forbidden');
    const settings = await sales.post(`${BASE}/customFields/contacts`, {
      key: 'x',
      label: 'X',
      type: 'TEXT',
    });
    expect(settings.status).toBe(403);
    expect((await sales.post(`${BASE}/contacts`, { given_name: 'Legacy sales role' })).status).toBe(
      201,
    );
    expect((await sales.get(`${BASE}/sales/contacts`)).status).toBe(403);
  });

  it('keeps legacy sales permissions while disabled and narrows them when enabled', async () => {
    const isolated = await createHarness();
    isolated.env.TENANT_DB = fakeTenantDbNamespace();
    const tenant = await seedTenant(isolated, 'acme');
    const adminUser = await seedUser(isolated, { email: 'legacy-admin@example.test' });
    const sellerUser = await seedUser(isolated, { email: 'legacy-seller@example.test' });
    await addMember(isolated, adminUser.id, tenant.id, 'owner');
    await addMember(isolated, sellerUser.id, tenant.id, 'sales');
    const admin = await login(isolated, 'legacy-admin@example.test');
    const seller = await login(isolated, 'legacy-seller@example.test');

    expect((await seller.get('/api/t/acme/me')).body['permissions']).toEqual(
      expect.arrayContaining(['contacts:write']),
    );
    const legacyWrite = await seller.post(`${BASE}/contacts`, { given_name: 'Legacy access' });
    expect(legacyWrite.status, JSON.stringify(legacyWrite.body)).toBe(201);

    const group = await admin.post(`${BASE}/sales/groups`, {
      name: 'Enabled sales role',
      mode: 'round_robin',
      members: [
        {
          user_id: sellerUser.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    expect(group.status).toBe(201);
    expect(
      (
        await admin.patch(`${BASE}/sales/settings`, {
          enabled: true,
          default_group_id: group.body['id'],
          version: 0,
        })
      ).status,
    ).toBe(200);

    expect((await seller.post(`${BASE}/contacts`, { given_name: 'Sales blocked' })).status).toBe(
      403,
    );
    expect((await seller.get(`${BASE}/sales/pipelines`)).status).toBe(200);
  });

  it('scopes the salesperson workspace by group ownership and requires interactive sessions', async () => {
    const group = await owner.post(`${BASE}/sales/groups`, {
      name: 'Consulenza',
      mode: 'round_robin',
      members: [
        {
          user_id: salesUserId,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: otherSalesUserId,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    expect(group.status).toBe(201);
    const settings = await owner.patch(`${BASE}/sales/settings`, {
      enabled: true,
      default_group_id: group.body['id'],
      time_zone: 'Europe/Rome',
      version: 0,
    });
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({
      enabled: true,
      default_group_id: group.body['id'],
      version: 1,
    });

    const own = await owner.post(`${BASE}/contacts`, {
      given_name: 'Assigned to sales',
      owner_id: salesUserId,
    });
    const groupContact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Assigned to group seller',
      owner_id: otherSalesUserId,
    });
    expect(own.status).toBe(201);
    expect(groupContact.status).toBe(201);

    const page = await sales.get(`${BASE}/sales/contacts?q=assigned&limit=50`);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ total: 2 });
    expect((page.body['data'] as Array<{ id: string }>).map(({ id }) => id).sort()).toEqual(
      [String(own.body['id']), String(groupContact.body['id'])].sort(),
    );
    expect((await otherSales.get(`${BASE}/sales/contacts`)).body).toMatchObject({ total: 1 });
    expect(
      (await sales.get(`${BASE}/sales/contacts/${String(groupContact.body['id'])}`)).status,
    ).toBe(200);
    expect((await sales.get(`${BASE}/contacts/${String(own.body['id'])}`)).status).toBe(403);
    expect((await sales.get('/api/v2/t/other/sales/contacts')).status).toBe(404);
    expect(
      (await sales.post(`${BASE}/search`, { entity: 'contact', columns: ['id'] })).status,
    ).toBe(403);
    expect((await sales.get(`${BASE}/sales/groups/${String(group.body['id'])}`)).status).toBe(200);
    expect(
      (
        await sales.patch(`${BASE}/sales/groups/${String(group.body['id'])}`, {
          version: 1,
          mode: 'manual',
        })
      ).status,
    ).toBe(403);

    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Sales scope key',
      scopes: ['sales:read'],
    });
    expect(key.status).toBe(201);
    const bearer = { authorization: `Bearer ${String(key.body['key'])}` };
    expect((await h.client().get(`${BASE}/sales/contacts`, bearer)).status).toBe(403);
  });

  it('creates a source-deduplicated intake through the session-only sales API', async () => {
    const group = await owner.post(`${BASE}/sales/groups`, {
      name: 'Intake group',
      mode: 'round_robin',
      members: [
        {
          user_id: salesUserId,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    expect(group.status).toBe(201);
    const pipeline = await owner.post(`${BASE}/pipelines`, {
      name: 'Sales intake API',
      stages: [{ name: 'Nuovo', probability: 0, kind: 'open', position: 0 }],
    });
    expect(pipeline.status).toBe(201);
    const contact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Intake contact',
      owner_id: null,
    });
    expect(contact.status).toBe(201);

    const input = {
      source_key: `api-test:${String(contact.body['id'])}:product-one`,
      source_type: 'api',
      source_label: 'Test API',
      contact_id: String(contact.body['id']),
      pipeline_id: String(pipeline.body['id']),
      interest_key: 'product-one',
      opportunity_title: 'Product one',
      group_id: String(group.body['id']),
    };
    const first = await owner.post(`${BASE}/sales/intakes`, input);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      state: 'assigned',
      assigned_to: salesUserId,
      existing: false,
    });
    const replay = await owner.post(`${BASE}/sales/intakes`, input);
    expect(replay.status).toBe(201);
    expect(replay.body).toMatchObject({
      opportunity_id: first.body['opportunity_id'],
      assignment_request_id: first.body['assignment_request_id'],
      task_id: first.body['task_id'],
      existing: true,
    });
    expect((await sales.get(`${BASE}/sales/pipelines`)).status).toBe(200);

    const sellerSale = await sales.post(`${BASE}/sales/intakes`, {
      ...input,
      source_key: `manual:${String(contact.body['id'])}:product-two`,
      source_type: 'manual',
      source_label: 'CRM',
      interest_key: 'product-two',
      opportunity_title: 'Product two',
      group_id: null,
    });
    expect(sellerSale.status).toBe(201);
    expect(sellerSale.body['assigned_to']).toBe(salesUserId);

    const conflicting = await owner.post(`${BASE}/sales/intakes`, {
      ...input,
      interest_key: 'different-product',
    });
    expect(conflicting.status).toBe(409);
  });

  it('keeps queue tickets anonymous until a seller claims one', async () => {
    const group = await owner.post(`${BASE}/sales/groups`, {
      name: 'Queue API group',
      mode: 'queue',
      members: [
        {
          user_id: salesUserId,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    expect(group.status).toBe(201);
    const pipeline = await owner.post(`${BASE}/pipelines`, { name: 'Queue API pipeline' });
    expect(pipeline.status).toBe(201);
    const contact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Hidden Queue Contact',
      emails: [{ email: 'hidden-queue@example.test' }],
      owner_id: null,
    });
    expect(contact.status).toBe(201);
    const intake = await owner.post(`${BASE}/sales/intakes`, {
      source_key: `queue-api:${String(contact.body['id'])}`,
      source_type: 'form',
      source_label: 'Richiesta form',
      contact_id: String(contact.body['id']),
      pipeline_id: String(pipeline.body['id']),
      interest_key: 'primary',
      opportunity_title: 'Prima vendita',
      group_id: String(group.body['id']),
    });
    expect(intake.status).toBe(201);
    expect(intake.body['state']).toBe('waiting');

    const queue = await sales.get(`${BASE}/sales/pool?limit=50`);
    expect(queue.status).toBe(200);
    expect(queue.body['total']).toBe(1);
    expect(JSON.stringify(queue.body)).not.toContain('Hidden Queue Contact');
    expect(JSON.stringify(queue.body)).not.toContain('hidden-queue@example.test');
    expect(queue.body['data']).toEqual([
      expect.objectContaining({
        id: intake.body['assignment_request_id'],
        group_id: group.body['id'],
        source_type: 'form',
      }),
    ]);
    expect((await otherSales.get(`${BASE}/sales/pool?limit=50`)).body).toMatchObject({
      total: 0,
      data: [],
    });

    const ticket = (queue.body['data'] as Array<{ id: string; version: number }>)[0]!;
    const claim = await sales.post(`${BASE}/sales/pool/${ticket.id}/claim`, {
      version: ticket.version,
    });
    expect(claim.status).toBe(200);
    expect(claim.body).toMatchObject({
      contact_id: contact.body['id'],
      opportunity_id: intake.body['opportunity_id'],
      assigned_to: salesUserId,
    });
    expect(
      (await sales.get(`${BASE}/sales/contacts/${String(contact.body['id'])}`)).body,
    ).toMatchObject({
      given_name: 'Hidden Queue Contact',
    });
  });

  it('records call intent and outcome through session-only sales routes', async () => {
    const group = await owner.post(`${BASE}/sales/groups`, {
      name: 'Calls API group',
      mode: 'round_robin',
      members: [
        {
          user_id: salesUserId,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    expect(group.status).toBe(201);
    const pipeline = await owner.post(`${BASE}/pipelines`, { name: 'Calls API pipeline' });
    expect(pipeline.status).toBe(201);
    const contact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Call API contact',
      phones: [{ number: '+393331234567' }],
      owner_id: salesUserId,
    });
    const opportunity = await owner.post(`${BASE}/opportunities`, {
      title: 'Call API opportunity',
      pipeline_id: pipeline.body['id'],
      contact_id: contact.body['id'],
      owner_id: salesUserId,
    });
    const task = await owner.post(`${BASE}/tasks`, {
      title: 'Call API task',
      type: 'call',
      assigned_to: salesUserId,
      contact_id: contact.body['id'],
      opportunity_id: opportunity.body['id'],
    });
    expect(contact.status).toBe(201);
    expect(opportunity.status).toBe(201);
    expect(task.status).toBe(201);
    const intent = await sales.post(`${BASE}/sales/calls/intents`, {
      intent_key: `calls-api:${String(contact.body['id'])}`,
      contact_id: contact.body['id'],
      opportunity_id: opportunity.body['id'],
      task_id: task.body['id'],
    });
    expect(intent.status).toBe(201);
    expect(intent.body).toMatchObject({
      contact_id: contact.body['id'],
      opportunity_id: opportunity.body['id'],
      task_id: task.body['id'],
      status: 'open',
      version: 1,
    });
    const saved = await sales.post(
      `${BASE}/sales/calls/intents/${String(intent.body['id'])}/record`,
      {
        version: 1,
        started_at: intent.body['started_at'],
        outcome: 'answered',
        duration_seconds: 375,
        note: 'Ha richiesto la proposta',
        next_task: {
          title: 'Inviare la proposta',
          due_at: '2027-01-03T09:00:00.000Z',
          type: 'email',
        },
      },
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      call: {
        contact_id: contact.body['id'],
        outcome: 'answered',
        duration_seconds: 375,
      },
      completed_task_id: task.body['id'],
    });
    expect((await owner.get(`${BASE}/tasks/${String(task.body['id'])}`)).body['status']).toBe(
      'completed',
    );
    const history = await sales.get(`${BASE}/sales/contacts/${String(contact.body['id'])}/calls`);
    expect(history.status).toBe(200);
    expect(history.body['data']).toEqual([
      expect.objectContaining({ id: (saved.body['call'] as Record<string, unknown>)['id'] }),
    ]);
    expect(
      (await otherSales.get(`${BASE}/sales/contacts/${String(contact.body['id'])}/calls`)).status,
    ).toBe(404);
  });

  it('serves only the caller’s sales tasks and completes only their own', async () => {
    const enabled = await owner.patch(`${BASE}/sales/settings`, { enabled: true, version: 1 });
    expect(enabled.status).toBe(200);
    const before = await sales.get(`${BASE}/sales/tasks?limit=50`);
    const initialTotal = Number(before.body['total']);
    const own = await owner.post(`${BASE}/tasks`, {
      title: 'Sales follow-up',
      assigned_to: salesUserId,
    });
    const foreign = await owner.post(`${BASE}/tasks`, {
      title: 'Another seller follow-up',
      assigned_to: otherSalesUserId,
    });
    expect(own.status).toBe(201);
    expect(foreign.status).toBe(201);

    const listed = await sales.get(`${BASE}/sales/tasks?limit=50`);
    expect(listed.status).toBe(200);
    expect(listed.body['total']).toBe(initialTotal + 1);
    expect(listed.body['data']).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: own.body['id'], status: 'open' })]),
    );
    expect(listed.body['data']).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: foreign.body['id'] })]),
    );
    expect(listed.body['time_zone']).toBe('Europe/Rome');

    expect(
      (await sales.post(`${BASE}/sales/tasks/${String(foreign.body['id'])}/complete`)).status,
    ).toBe(404);
    expect(
      (await sales.post(`${BASE}/sales/tasks/${String(own.body['id'])}/complete`)).status,
    ).toBe(200);
    expect((await otherSales.get(`${BASE}/sales/tasks?limit=50`)).body['total']).toBe(1);
    expect((await owner.get(`${BASE}/tasks/mine?limit=50`)).body).toMatchObject({
      total: 0,
      data: [],
      time_zone: 'Europe/Rome',
    });
  });
});

describe('REST v2 CRUD, errors and idempotency', () => {
  it('creates, reads, lists and validates contacts', async () => {
    const created = await owner.post(`${BASE}/contacts`, {
      given_name: 'Ada',
      family_name: 'Lovelace',
      emails: [{ email: 'ada@example.com' }],
    });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    expect(created.body['emails']).toEqual([
      { email: 'ada@example.com', label: null, is_primary: true },
    ]);

    const fetched = await viewer.get(`${BASE}/contacts/${id}`);
    expect(fetched.body['family_name']).toBe('Lovelace');

    const list = await owner.get(`${BASE}/contacts?q=lovelace&limit=5`);
    expect(list.status).toBe(200);
    expect((list.body['data'] as Array<{ id: string }>).map((c) => c.id)).toEqual([id]);
    expect(list.body['next_cursor']).toBeNull();

    const invalid = await owner.post(`${BASE}/contacts`, {
      given_name: 'X',
      emails: [{ email: 'nope' }],
      extra: 1,
    });
    expect(invalid.status).toBe(422);
    expect(invalid.body['error']).toBe('validation_failed');
    expect(Array.isArray(invalid.body['details'])).toBe(true);

    const domain = await owner.post(`${BASE}/contacts`, {});
    expect(domain.status).toBe(422);
    expect(domain.body).toMatchObject({
      error: 'validation_failed',
      details: [{ path: 'given_name' }],
    });

    const missing = await owner.get(`${BASE}/contacts/01NOTFOUND`);
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({
      error: 'not_found',
      message: 'contact 01NOTFOUND not found',
    });
  });

  it('replays POSTs with the same Idempotency-Key and rejects key reuse with another body', async () => {
    const headers = { 'idempotency-key': 'create-grace-1' };
    const first = await owner.post(`${BASE}/contacts`, { given_name: 'Grace' }, headers);
    const second = await owner.post(`${BASE}/contacts`, { given_name: 'Grace' }, headers);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body['id']).toBe(first.body['id']);
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    const list = await owner.get(`${BASE}/contacts?q=grace`);
    expect(list.body['data']).toHaveLength(1);

    const conflict = await owner.post(`${BASE}/contacts`, { given_name: 'Other' }, headers);
    expect(conflict.status).toBe(422);
    expect(conflict.body['error']).toBe('idempotency_conflict');
    // Keys are scoped per caller.
    const otherCaller = await sales.post(`${BASE}/contacts`, { given_name: 'Grace' }, headers);
    expect(otherCaller.body['id']).not.toBe(first.body['id']);
  });

  it('checks current route permission before replaying a stored response', async () => {
    const isolated = await createHarness();
    isolated.env.TENANT_DB = fakeTenantDbNamespace();
    const tenant = await seedTenant(isolated, 'acme');
    const adminUser = await seedUser(isolated, { email: 'idem-admin@example.test' });
    const memberUser = await seedUser(isolated, { email: 'idem-member@example.test' });
    await addMember(isolated, adminUser.id, tenant.id, 'owner');
    await addMember(isolated, memberUser.id, tenant.id, 'marketer');
    const admin = await login(isolated, 'idem-admin@example.test');
    const member = await login(isolated, 'idem-member@example.test');
    const headers = { 'idempotency-key': 'permission-before-replay' };

    const first = await member.post(`${BASE}/contacts`, { given_name: 'Private replay' }, headers);
    expect(first.status).toBe(201);
    await stepUp(isolated, admin);
    expect(
      (await admin.patch(`/api/t/acme/members/${memberUser.id}`, { role: 'viewer' })).status,
    ).toBe(200);

    const replay = await member.post(`${BASE}/contacts`, { given_name: 'Private replay' }, headers);
    expect(replay.status).toBe(403);
    expect(replay.headers.get('idempotent-replayed')).toBeNull();
  });

  it('runs search, tags and saved searches end to end', async () => {
    const tag = await owner.post(`${BASE}/tags`, { name: 'VIP' });
    const contact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Linus',
      tag_ids: [tag.body['id']],
    });
    const applied = await owner.post(`${BASE}/tags/${String(tag.body['id'])}/apply`, {
      contact_ids: [contact.body['id'], 'missing'],
    });
    expect(applied.body).toMatchObject({ changed: 0, missing_contact_ids: ['missing'] });

    const query = {
      entity: 'contact',
      filter: {
        type: 'group',
        op: 'and',
        conditions: [{ type: 'tags', match: 'all', tag_ids: [tag.body['id']] }],
      },
      columns: ['given_name', 'tags'],
    };
    const result = await viewer.post(`${BASE}/search`, query);
    expect(result.status).toBe(200);
    expect(result.body['data']).toEqual([
      { id: contact.body['id'], given_name: 'Linus', tags: [tag.body['id']] },
    ]);

    const saved = await owner.post(`${BASE}/savedSearches`, { name: 'VIPs', query });
    expect(saved.status).toBe(201);
    const executed = await viewer.post(
      `${BASE}/savedSearches/${String(saved.body['id'])}/execute`,
      {},
    );
    expect(executed.body['data']).toHaveLength(1);
    expect((await viewer.post(`${BASE}/savedSearches`, { name: 'x', query })).status).toBe(403);

    const global = await viewer.get(`${BASE}/search?q=linus`);
    expect(global.body).toMatchObject({
      mode: 'fts5',
      data: [{ type: 'contact', title: 'Linus' }],
    });
  });

  it('accepts API keys limited to their scopes', async () => {
    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'read only',
      scopes: ['contacts:read'],
    });
    expect(key.status).toBe(201);
    const bearer = { authorization: `Bearer ${String(key.body['key'])}` };
    const client = h.client();
    expect((await client.get(`${BASE}/contacts`, bearer)).status).toBe(200);
    expect((await client.post(`${BASE}/contacts`, { given_name: 'Nope' }, bearer)).status).toBe(
      403,
    );
    expect((await client.get('/api/v2/t/other/contacts', bearer)).status).toBe(404);
  });

  it('imports a streamed CSV', async () => {
    await owner.post(`${BASE}/customFields/contacts`, {
      key: 'plan',
      label: 'Plan',
      type: 'DROPDOWN',
      options: [
        { value: 'free', label: 'Free' },
        { value: 'pro', label: 'Pro' },
      ],
    });
    const job = await owner.post(`${BASE}/imports`, {
      entity: 'contact',
      mapping: { Nome: 'given_name', Email: 'email', Piano: 'custom.plan', Etichette: 'tags' },
    });
    expect(job.status).toBe(201);
    const csv =
      'Nome;Email;Piano;Etichette\nMario;mario@example.com;Pro;Webinar\nAnna;anna@example.com;Gold;\n';
    const response = await app.request(
      `${ORIGIN}${BASE}/imports/${String(job.body['id'])}/csv`,
      {
        method: 'PUT',
        headers: {
          origin: ORIGIN,
          'x-amable-csrf': '1',
          'content-type': 'text/csv',
          cookie: [...owner.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        },
        body: csv,
      },
      h.env,
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: 'completed', total_rows: 2, created: 1, failed: 1 });
    const again = await owner.request('PUT', `${BASE}/imports/${String(job.body['id'])}/csv`, 'x');
    expect(again.status).toBe(409);
  });
});

describe('OpenAPI document', () => {
  it('is served at /api/v2/openapi.json and declares a permission on every operation', async () => {
    const res = await h.client().get('/api/v2/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body['openapi']).toBe('3.1.0');
    expect((res.body['info'] as Record<string, unknown>)['description']).toContain(
      'except sales contact transfers',
    );
    const paths = res.body['paths'] as Record<string, Record<string, Record<string, unknown>>>;
    const operations = Object.values(paths).flatMap((methods) => Object.values(methods));
    expect(operations.length).toBeGreaterThan(80);
    for (const operation of operations) {
      expect(typeof operation['x-amable-permission']).toBe('string');
      expect(operation['responses']).toHaveProperty('403');
    }
    expect(Object.keys(paths)).toEqual(
      expect.arrayContaining([
        '/contacts',
        '/contacts/{id}/merge',
        '/companies',
        '/tags/{id}/apply',
        '/customFields/{entity}',
        '/notes',
        '/tasks',
        '/appointments',
        '/calendar',
        '/opportunities',
        '/pipelines',
        '/savedSearches/{id}/execute',
        '/search',
        '/imports/{id}/csv',
      ]),
    );
  });
});
