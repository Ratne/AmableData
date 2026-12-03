import {
  enrollmentSchema,
  pageOf,
  publishResultSchema,
  validationResultSchema,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import { beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AutomationEngine } from '../../src/automation/engine';
import { catalog } from '../../src/mcp/catalog';
import { maskCredentialText } from '../../src/mcp/result';
import { buildTools, MAX_RESULT_CHARS, type ToolContext } from '../../src/mcp/tools';
import { fakeEngineNamespace, edge, goal, graph, seq } from '../automation/helpers';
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
import { mcpClient } from './helpers';

const BASE = '/api/v2/t/acme';
let h: Harness;
let owner: TestClient;
let key: string;
let engine: AutomationEngine;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock, (instance) => {
    engine = instance;
  });
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'automation-owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  owner = await login(h, user.email);
  await stepUp(h, owner);
  const result = await owner.post('/api/t/acme/api-keys', {
    name: 'Automation review',
    scopes: ['automations:read'],
  });
  expect(result.status).toBe(201);
  key = String(result.body['key']);
});

it('serves the automation reference as a tool and permission-gated resources', async () => {
  const uri = 'amable://reference/automations';
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const listed = await client.listResources();
    expect(listed.resources).toHaveLength(44);
    for (const [suffix, args, expected] of [
      ['', {}, { nodes: ['goal', 'sequence', 'decision', 'note'] }],
      ['/topics/filters', { topic: 'filters' }, { tool: 'describe_search' }],
      ['/triggers/lead_score', { trigger: 'lead_score' }, { events: ['contact.score_changed'] }],
      ['/steps/delay', { step: 'delay' }, { effect: 'internal' }],
    ] as const) {
      const result = await client.callTool({
        name: 'describe_automation_builder',
        arguments: args,
      });
      expect(result.isError).toBe(false);
      const resource = await client.readResource({ uri: uri + suffix });
      expect(resource.contents).toHaveLength(1);
      const [contents] = resource.contents;
      if (contents === undefined || !('text' in contents))
        throw new Error('Expected a text resource');
      expect(result.content).toEqual([{ type: 'text', text: contents.text }]);
      expect(JSON.parse(contents.text)).toMatchObject(expected);
    }
    const invalid = await client.callTool({
      name: 'describe_automation_builder',
      arguments: { trigger: 'missing' },
    });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid.content)).toContain('lead_score');
  } finally {
    await client.close();
  }
  const legacy = mcpClient(h, key, '2025');
  try {
    await legacy.connect();
    const resource = await legacy.client.readResource({ uri: uri + '/topics/filters' });
    expect(resource.contents).toEqual([
      expect.objectContaining({
        uri: uri + '/topics/filters',
        text: expect.stringContaining('describe_search'),
      }),
    ]);
  } finally {
    await legacy.client.close();
  }
  const denied = await owner.post('/api/t/acme/api-keys', {
    name: 'No automation scope',
    scopes: ['contacts:read'],
  });
  const restricted = mcpClient(h, String(denied.body['key']), '2026');
  try {
    await restricted.connect();
    expect(
      (await restricted.client.listTools()).tools.some(
        ({ name }) => name === 'describe_automation_builder',
      ),
    ).toBe(false);
    await expect(restricted.client.readResource({ uri })).rejects.toThrow();
  } finally {
    await restricted.client.close();
  }
  const deniedRead = await h.client().post(
    '/api/mcp/t/acme',
    {
      jsonrpc: '2.0',
      id: 'resource-fixture',
      method: 'resources/read',
      params: { uri },
    },
    { authorization: `Bearer ${String(denied.body['key'])}` },
  );
  expect(deniedRead.status).toBe(200);
  expect(deniedRead.body).toMatchObject({
    jsonrpc: '2.0',
    id: 'resource-fixture',
    error: { code: expect.any(Number) },
  });
  expect(deniedRead.body).not.toHaveProperty('result');
});

it('applies the validation response budget after redacting credential-shaped fixture IDs', async () => {
  const identifier = (i: number) => ['whsec', `fixture${String(i).padStart(3, '0')}`].join('_');
  const sequences = Array.from({ length: 7 }, (_, j) =>
    seq(
      identifier(800 + j),
      Array.from({ length: 100 }, (_, i) => ({ id: identifier(j * 100 + i), type: 'end' })),
    ),
  );
  const draft = graph(
    [goal('entry', [{ type: 'api', call_name: 'budget-fixture' }]), ...sequences],
    sequences.map(({ id }) => edge('entry', id)),
  );
  const rest = await owner.post(`${BASE}/automations/validate`, { graph: draft });
  expect(rest.status).toBe(200);
  const serialized = JSON.stringify(rest.body);
  expect(serialized.length).toBeLessThan(MAX_RESULT_CHARS);
  expect(maskCredentialText(serialized).length).toBeGreaterThan(MAX_RESULT_CHARS);
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const result = await client.callTool({
      name: 'validate_automation',
      arguments: { graph: draft },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('result_too_large');
    expect(result.structuredContent).toBeUndefined();
  } finally {
    await client.close();
  }
});

it('validates saved and inline draft graphs through the MCP endpoint', async () => {
  const draft = graph(
    [
      goal('g', [{ type: 'api', call_name: 'review-fixture' }]),
      seq('s', [{ id: 'm', type: 'send_email', template_id: 'fixture' }]),
    ],
    [edge('g', 's')],
  );
  const created = await owner.post(`${BASE}/automations`, { name: 'Review', graph: draft });
  expect(created.status).toBe(201);
  const id = created.body['id'];
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const tools = (await client.listTools()).tools;
    expect(tools.find(({ name }) => name === 'validate_automation')).toMatchObject({
      inputSchema: {
        type: 'object',
        anyOf: [
          { required: ['id'] },
          {
            required: ['graph'],
            properties: {
              graph: {
                required: ['schema_version', 'nodes', 'edges'],
                properties: {
                  nodes: { type: 'array', items: { required: ['id', 'type', 'position'] } },
                  edges: { type: 'array' },
                },
              },
              settings: { type: 'object' },
            },
          },
        ],
      },
      outputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    });
    const inline = await client.callTool({
      name: 'validate_automation',
      arguments: { graph: draft },
    });
    expect(inline.isError).toBe(false);
    expect(inline.structuredContent).toMatchObject({
      valid: true,
      effects: [{ node_id: 's', step_id: 'm', step_type: 'send_email', kind: 'outbound' }],
    });
    const saved = await client.callTool({ name: 'validate_automation', arguments: { id } });
    expect(saved.isError).toBe(false);
    expect(saved.structuredContent).toEqual({
      ...validationResultSchema.parse(inline.structuredContent),
      draft_revision: 1,
    });
    const synthetic = ['whsec', 'synthetic123'].join('_');
    const masked = await client.callTool({
      name: 'validate_automation',
      arguments: {
        graph: graph(
          [
            goal('masked-entry', [{ type: 'api', call_name: 'redaction-fixture' }]),
            seq(synthetic, [{ id: `${synthetic}_step`, type: 'end' }]),
          ],
          [edge('masked-entry', synthetic)],
        ),
      },
    });
    expect(masked.isError).toBe(false);
    expect(masked.structuredContent).toMatchObject({
      effects: [
        {
          node_id: '[hidden: read it in the web app]',
          step_id: '[hidden: read it in the web app]',
        },
      ],
    });
    expect(JSON.stringify(masked)).not.toContain(synthetic);
    const invalid = await client.callTool({
      name: 'validate_automation',
      arguments: { id, graph: draft },
    });
    expect(invalid.isError).toBe(true);
    const invalidStep = graph(
      [goal('g', [{ type: 'api', call_name: 'fixture' }]), seq('s', [])],
      [edge('g', 's')],
    );
    const malformed = {
      ...invalidStep,
      nodes: invalidStep.nodes.map((node) =>
        node.type === 'sequence' ? { ...node, steps: [{ id: 'm', type: 'delay' }] } : node,
      ),
    };
    const rejected = await client.callTool({
      name: 'validate_automation',
      arguments: { graph: malformed },
    });
    expect(rejected.isError).toBe(true);
    expect(JSON.stringify(rejected.content)).toContain('invalid_arguments');
  } finally {
    await client.close();
  }
});

it('explains empty goal matches and denies both immediate-start tools without outbound', async () => {
  const scopes = ['automations:read', 'automations:write', 'automations:trigger'];
  const standard = await owner.post('/api/t/acme/api-keys', { name: 'Goal fixture', scopes });
  const restricted = await owner.post('/api/t/acme/api-keys', {
    name: 'No outbound fixture',
    scopes,
    kind: 'agent',
    policy: { outbound: 'deny' },
  });
  expect(standard.status).toBe(201);
  expect(restricted.status).toBe(201);
  const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Fixture' });
  const args = {
    callName: 'unmatched-fixture',
    contact_id: contact.body['id'],
    event_id: 'event-fixture',
  };
  const allowed = mcpClient(h, String(standard.body['key']), '2026');
  const denied = mcpClient(h, String(restricted.body['key']), '2026');
  try {
    await allowed.connect();
    const empty = await allowed.client.callTool({
      name: 'trigger_automation_goal',
      arguments: args,
    });
    expect(empty.isError).toBe(false);
    if (!Array.isArray(empty.content) || empty.content[0]?.['type'] !== 'text')
      throw new Error('Expected tool text');
    expect(JSON.parse(empty.content[0]['text'])).toMatchObject({
      matched: [],
      duplicate: false,
      possible_reasons: expect.arrayContaining([expect.stringContaining('exact call name')]),
    });

    await denied.connect();
    const available = (await denied.client.listTools()).tools.map(({ name }) => name);
    for (const [name, parameters] of [
      ['trigger_automation_goal', args],
      ['enroll_in_automation', { id: 'fixture-automation', contact_id: contact.body['id'] }],
    ] as const) {
      expect(available).not.toContain(name);
      const call = await denied.client.callTool({ name, arguments: parameters });
      expect(call.isError).toBe(true);
      if (!Array.isArray(call.content) || call.content[0]?.['type'] !== 'text')
        throw new Error('Expected tool text');
      expect(JSON.parse(call.content[0]['text'])).toMatchObject({
        error: 'risk_class_disabled',
        class: 'outbound',
        hint: expect.stringContaining('outbound'),
      });
    }
  } finally {
    await Promise.all([allowed.client.close(), denied.client.close()]);
  }
});

it('finds and diagnoses a failed enrollment with metadata from the published graph', async () => {
  const draft = graph(
    [
      goal('g', [{ type: 'api', call_name: 'failure-fixture' }]),
      {
        ...seq('s', [
          {
            id: 'order',
            type: 'create_order',
            items: [{ product_id: 'missing-product', quantity: 1 }],
          },
        ]),
        label: 'Published fixture',
      },
    ],
    [edge('g', 's')],
  );
  const created = await owner.post(`${BASE}/automations`, {
    name: 'Failure fixture',
    graph: draft,
  });
  expect(created.status).toBe(201);
  const id = String(created.body['id']);
  const published = await owner.post(`${BASE}/automations/${id}/publish`);
  expect(published.status).toBe(200);
  const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Fixture' });
  const enrollment = await owner.post(`${BASE}/automations/${id}/enrollments`, {
    contact_id: contact.body['id'],
    node_id: 's',
  });
  expect(enrollment.status).toBe(201);
  await engine.runDue();
  const replacement = {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === 's' ? { ...seq('s', [{ id: 'end', type: 'end' }]), label: 'New draft' } : node,
    ),
  };
  expect(
    (
      await owner.request('PUT', `${BASE}/automations/${id}/draft`, {
        revision: 1,
        graph: replacement,
      })
    ).status,
  ).toBe(200);
  const repairKey = await owner.post('/api/t/acme/api-keys', {
    name: 'Repair fixture',
    scopes: ['automations:read', 'automations:write', 'automations:publish'],
  });
  expect(repairKey.status).toBe(201);
  const { client, connect } = mcpClient(h, String(repairKey.body['key']), '2026');
  try {
    await connect();
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(false);
      if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
        throw new Error('Expected tool text');
      return JSON.parse(result.content[0]['text']) as Record<string, unknown>;
    };
    const stats = await call('get_automation_stats', { id });
    expect(stats['nodes']).toContainEqual(
      expect.objectContaining({
        node_id: 's',
        step_id: 'order',
        node_label: 'Published fixture',
        step_type: 'create_order',
        errors: 1,
      }),
    );
    const list = await call('list_automation_enrollments', {
      id,
      status: 'failed',
      node_id: 's',
      scope: 'visited',
      contact_id: contact.body['id'],
    });
    expect(list['data']).toEqual([
      expect.objectContaining({ id: enrollment.body['id'], status: 'failed' }),
    ]);
    const details = await call('call_operation', {
      id: 'crm.get_automations_id_enrollments_enrollment_id',
      path_params: { id, enrollmentId: enrollment.body['id'] },
    });
    expect(details['log']).toContainEqual(
      expect.objectContaining({ kind: 'step_failed', step_id: 'order' }),
    );
    await call('call_operation', {
      id: 'crm.post_automations_id_publish',
      path_params: { id },
    });
    const repaired = await call('enroll_in_automation', {
      id,
      contact_id: contact.body['id'],
      node_id: 's',
    });
    await engine.runDue();
    const completed = await call('list_automation_enrollments', {
      id,
      status: 'completed',
      contact_id: contact.body['id'],
    });
    expect(completed['data']).toEqual([
      expect.objectContaining({ id: repaired['id'], status: 'completed' }),
    ]);
  } finally {
    await client.close();
  }
});

it('keeps the enrollments and REST cursor when positions exceed the tool budget', async () => {
  const sequences = Array.from({ length: 300 }, (_, i) =>
    seq(`fixture-enrollment-sequence-${i}`, [{ id: `fixture-end-step-${i}`, type: 'end' }]),
  );
  const draft = graph(
    [goal('entry', [{ type: 'api', call_name: 'enrollment-budget-fixture' }]), ...sequences],
    sequences.map(({ id }) => edge('entry', id)),
  );
  const created = await owner.post(`${BASE}/automations`, {
    name: 'Enrollment budget fixture',
    graph: draft,
  });
  expect(created.status).toBe(201);
  const id = String(created.body['id']);
  const path = `${BASE}/automations/${id}/enrollments`;
  expect((await owner.post(`${BASE}/automations/${id}/publish`)).status).toBe(200);
  for (let i = 0; i < 3; i++) {
    const contact = await owner.post(`${BASE}/contacts`, {
      given_name: `Enrollment budget fixture ${i}`,
    });
    expect(contact.status).toBe(201);
    expect(
      (await owner.post(path, { contact_id: contact.body['id'], node_id: 'entry' })).status,
    ).toBe(201);
  }

  const readRest = async (query: string) => {
    const response = await owner.get(`${path}?${query}`);
    expect(response.status).toBe(200);
    return pageOf(enrollmentSchema).parse(response.body);
  };
  const small = await readRest('limit=1');
  const wide = await readRest('limit=2');
  expect(JSON.stringify(small).length).toBeLessThan(MAX_RESULT_CHARS);
  expect(JSON.stringify(wide).length).toBeGreaterThan(MAX_RESULT_CHARS);
  expect(wide.data.map(({ positions }) => positions.length)).toEqual([300, 300]);

  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const list = async (limit: number, cursor?: string) => {
      const result = await client.callTool({
        name: 'list_automation_enrollments',
        arguments: { id, limit, ...(cursor === undefined ? {} : { cursor }) },
      });
      expect(result.isError).toBe(false);
      if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
        throw new Error('Expected tool text');
      const output = result.content[0]['text'];
      expect(output.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
      return JSON.parse(output) as Record<string, unknown>;
    };
    expect(await list(1)).toEqual(small);
    const compact = await list(2);
    expect(compact['next_cursor']).toEqual(wide.next_cursor);
    expect(compact['data']).toEqual(
      wide.data.map(({ positions, ...enrollment }) => ({
        ...enrollment,
        positions_omitted: positions.length,
      })),
    );
    expect(compact['positions_omitted']).toBe(600);
    expect(compact['note']).toContain('crm.get_automations_id_enrollments_enrollment_id');

    const cursor = z.string().parse(compact['next_cursor']);
    const next = await readRest(`limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(next.data).toHaveLength(1);
    expect(next.next_cursor).toBeNull();
    expect(await list(2, cursor)).toEqual(next);
  } finally {
    await client.close();
  }
});

it('keeps enrollment totals and reports omitted counters for a large published graph', async () => {
  const syntheticCredential = ['whsec', 'fixturexyz'].join('_');
  const sequences = Array.from({ length: 14 }, (_, j) => ({
    ...seq(
      'large-sequence-' + j,
      Array.from({ length: 100 }, (_, i) => ({ id: 'step-' + (j * 100 + i), type: 'end' })),
    ),
    label: j === 0 ? 'Fixture' : syntheticCredential,
  }));
  const draft = graph(
    [goal('entry', [{ type: 'api', call_name: 'stats-fixture' }]), ...sequences],
    sequences.map(({ id }) => edge('entry', id)),
  );
  const created = await owner.post(`${BASE}/automations`, {
    name: 'Large published fixture',
    graph: draft,
  });
  expect(created.status).toBe(201);
  const id = String(created.body['id']);
  const published = await owner.post(`${BASE}/automations/${id}/publish`);
  expect(published.status).toBe(200);
  const { version } = publishResultSchema.parse(published.body);
  const raw = await owner.get(`${BASE}/automations/${id}/stats`);
  expect(raw.status).toBe(200);
  expect(JSON.stringify(raw.body).length).toBeGreaterThan(MAX_RESULT_CHARS);
  const { client, connect } = mcpClient(h, key, '2026');
  const get = vi.spyOn(engine, 'getAutomation');
  const getVersion = vi.spyOn(engine, 'getVersion');
  const arm = vi.spyOn(engine, 'arm');
  try {
    await connect();
    const result = await client.callTool({ name: 'get_automation_stats', arguments: { id } });
    expect(result.isError).toBe(false);
    if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
      throw new Error('Expected tool text');
    const output = result.content[0]['text'];
    expect(output.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(output).not.toContain(syntheticCredential);
    expect(output).toContain('[hidden: read it in the web app]');
    const parsed = JSON.parse(output);
    expect(parsed.enrollments).toEqual({ active: 0, completed: 0, removed: 0, failed: 0 });
    expect(parsed.nodes_omitted).toBeGreaterThan(0);
    expect(parsed.nodes.length + parsed.nodes_omitted).toBe(1415);
    expect(parsed.nodes).toContainEqual(
      expect.objectContaining({ step_type: 'end', node_label: 'Fixture' }),
    );
    expect(get).toHaveBeenCalledExactlyOnceWith({ id });
    expect(getVersion).toHaveBeenCalledExactlyOnceWith({ id, versionId: version.id });
    expect(arm).not.toHaveBeenCalled();
  } finally {
    arm.mockRestore();
    getVersion.mockRestore();
    get.mockRestore();
    await client.close();
  }
});

it.each(['crm.get_automations_id', 'crm.get_automations_id_versions_version_id'])(
  'returns counters without fetching graph metadata when %s is unavailable to the caller',
  async (deniedOperation) => {
    const registry = catalog();
    const byId = new Map(registry.byId);
    const operation = byId.get(deniedOperation)!;
    byId.set(deniedOperation, { ...operation, permission: 'users:manage' });
    const permissions = new Set<Permission>(['automations:read']);
    const automationId = 'fixture';
    const stats = {
      automation_id: automationId,
      enrollments: { active: 0, completed: 0, removed: 0, failed: 0 },
      nodes: [
        { node_id: 'sequence', step_id: 'step', active: 0, entered: 0, completed: 0, errors: 0 },
      ],
    };
    const reads: string[] = [];
    const ctx: ToolContext = {
      catalog: { ...registry, byId },
      caller: {
        auth: {
          kind: 'session',
          apiKey: null,
          user: {
            id: 'fixture',
            email: 'fixture@example.test',
            name: null,
            locale: 'en',
            theme: 'system',
            lastTenantId: null,
          },
          session: { publicId: 'fixture', hash: 'fixture', stepUpAt: null },
        },
        tenant: {
          tenant: { id: 'fixture', slug: 'acme', name: 'Fixture' },
          role: 'viewer',
          mcpDisabledAt: null,
          permissions,
          can: (permission) => permissions.has(permission),
        },
      },
      target: {
        origin: 'https://mcp.example.test',
        authorization: '',
        slug: 'acme',
        requestId: null,
        async fetcher(request) {
          reads.push(new URL(request.url).pathname);
          return Response.json(stats);
        },
      },
      edgeOrigin: 'https://mcp.example.test',
    };
    const tool = buildTools(ctx.catalog).find(
      (candidate) => candidate.definition.name === 'get_automation_stats',
    )!;
    const result = await tool.run({ id: automationId }, ctx);
    expect(result.isError).toBe(false);
    expect(reads).toEqual([`/api/v2/t/acme/automations/${automationId}/stats`]);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      ...stats,
      nodes: [{ ...stats.nodes[0], node_label: null, step_type: null }],
    });
  },
);
