import {
  automationGraphSchema,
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
import { doc, fakeEngineNamespace, edge, goal, graph, seq } from '../automation/helpers';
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
import { fakeEditSessions } from '../helpers/edit-lock';
import { mcpClient } from './helpers';

const BASE = '/api/v2/t/acme';
let h: Harness;
let owner: TestClient;
let key: string;
let engine: AutomationEngine;
let tenantId: string;
const editSessions = fakeEditSessions();

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock, (instance) => {
    engine = instance;
  });
  const tenant = await seedTenant(h, 'acme');
  tenantId = tenant.id;
  h.env.EDIT_SESSION = editSessions.namespace;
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
    expect(listed.resources).toHaveLength(50);
    expect(listed.resources.map((r) => r.uri)).toEqual(
      expect.arrayContaining(
        ['course_started', 'lesson_completed', 'course_completed', 'lesson_published'].map(
          (type) => `${uri}/triggers/${type}`,
        ),
      ),
    );
    for (const [suffix, args, expected] of [
      ['', {}, { nodes: ['goal', 'sequence', 'decision', 'note'] }],
      ['/topics/filters', { topic: 'filters' }, { tool: 'describe_search' }],
      ['/triggers/lead_score', { trigger: 'lead_score' }, { events: ['contact.score_changed'] }],
      ['/steps/delay', { step: 'delay' }, { effect: 'internal' }],
      [
        '/steps/javascript',
        { step: 'javascript' },
        { effect: 'admin', example: { type: 'javascript' } },
      ],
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

it('denies draft writes before validating a graph for a read-only key', async () => {
  const { client, connect } = mcpClient(h, key, '2026');
  const malformedGraph = graph([seq('sequence', [{ id: 'step', type: 'end' }])], []);
  const invalidStep = { ...malformedGraph.nodes[0], steps: [{ id: 'step', type: 'delay' }] };
  try {
    await connect();
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(names).toContain('get_automation');
    for (const [name, args] of [
      ['create_automation', { name: 'Denied fixture' }],
      ['save_automation_draft', { id: 'fixture', revision: 1 }],
    ] as const) {
      expect(names).not.toContain(name);
      const result = await client.callTool({
        name,
        arguments: {
          ...args,
          graph: { ...malformedGraph, nodes: [invalidStep] },
        },
      });
      expect(result.isError).toBe(true);
      if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
        throw new Error('Expected the permission error as tool text');
      expect(JSON.parse(result.content[0]['text'])).toMatchObject({
        status: 403,
        error: 'forbidden',
        missing: ['automations:write'],
      });
    }
  } finally {
    await client.close();
  }
});

it('creates and saves positioned graphs through MCP and returns a compact revision summary', async () => {
  const credentials = await owner.post('/api/t/acme/api-keys', {
    name: 'Draft fixture',
    scopes: ['automations:read', 'automations:write'],
  });
  expect(credentials.status).toBe(201);
  const { client, connect } = mcpClient(h, String(credentials.body['key']), '2026');
  const draft = graph(
    [
      goal('entry', [{ type: 'api', call_name: 'layout-fixture' }]),
      seq('a', [{ id: 'step-a', type: 'end' }]),
      seq('b', [{ id: 'step-b', type: 'end' }]),
    ],
    [edge('entry', 'a'), edge('entry', 'b')],
  );
  const unpositioned = {
    ...draft,
    nodes: draft.nodes.map(({ position: _position, ...node }) => node),
  };
  try {
    await connect();
    const call = async (name: string, args: Record<string, unknown>, isError = false) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(isError);
      if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
        throw new Error('Expected a text tool result');
      return JSON.parse(result.content[0]['text']) as Record<string, unknown>;
    };
    const created = await call('create_automation', {
      name: 'Layout preview',
      graph: unpositioned,
    });
    expect(created).toMatchObject({ status: 'draft', draft_revision: 1 });
    const id = String(created['id']);
    const read = await call('get_automation', { id });
    const savedGraph = automationGraphSchema.parse(read['draft_graph']);
    const [entry, a, b] = savedGraph.nodes;
    expect(entry?.position.x).toBeLessThan(a!.position.x);
    expect(a?.position.x).toBe(b?.position.x);
    expect(Math.abs(a!.position.y - b!.position.y)).toBeGreaterThan(100);
    expect(await call('get_automation', { id, fields: 'metadata' })).not.toHaveProperty(
      'draft_graph',
    );
    const lock = `${tenantId}:automations:${id}`;
    editSessions.hold(lock, 'fixture-editor', 'Draft editor');
    try {
      expect(
        await call('save_automation_draft', { id, revision: 1, graph: unpositioned }, true),
      ).toMatchObject({ status: 423, error: 'locked', holder: { user_name: 'Draft editor' } });
    } finally {
      editSessions.release(lock);
    }
    expect(await call('save_automation_draft', { id, revision: 1, graph: unpositioned })).toEqual({
      valid: true,
      draft_revision: 2,
      issues: [],
      editor_url: `/t/acme/automations/${id}`,
    });
    expect(
      await call('save_automation_draft', { id, revision: 1, graph: unpositioned }, true),
    ).toMatchObject({
      status: 409,
      error: 'conflict',
      hint: expect.stringContaining('reapply your changes'),
    });
    expect(
      await call('update_automation', { id, settings: { reentry: 'multiple' } }),
    ).toMatchObject({ settings: { reentry: 'multiple' }, draft_revision: 3 });

    const mixed = {
      ...unpositioned,
      nodes: [
        ...unpositioned.nodes.map((node) =>
          node.id === 'entry' ? { ...node, position: { x: 330, y: 0 } } : node,
        ),
        { id: 'wide-note', type: 'note', text: 'Fixture', width: 500 },
        { id: 'small-note', type: 'note', text: 'Small fixture', width: 40, height: 30 },
      ],
    };
    expect(await call('save_automation_draft', { id, revision: 3, graph: mixed })).toMatchObject({
      draft_revision: 4,
    });
    const anchored = automationGraphSchema.parse(
      (await call('get_automation', { id }))['draft_graph'],
    );
    expect(anchored.nodes[0]?.position).toEqual({ x: 330, y: 0 });
    for (const node of anchored.nodes.slice(1, 3)) {
      expect(node.position.x).toBe(330);
      expect(node.position.y).toBeGreaterThanOrEqual(120);
    }
    const note = anchored.nodes.find(({ id }) => id === 'wide-note');
    expect(note?.type).toBe('note');
    if (note?.type !== 'note') throw new Error('Expected the wide note');
    const leftmostFlow = Math.min(
      ...anchored.nodes.filter(({ type }) => type !== 'note').map(({ position }) => position.x),
    );
    expect(note.position.x + (note.width ?? 0)).toBeLessThan(leftmostFlow);
    const smallNote = anchored.nodes.find(({ id }) => id === 'small-note');
    expect(smallNote?.position.x).toBeLessThanOrEqual(leftmostFlow - 140);
    expect(smallNote?.position.y).toBeGreaterThanOrEqual(note.position.y + 120);

    const manySequences = Array.from({ length: 10 }, (_, i) =>
      seq(
        'sequence-' + i,
        Array.from({ length: 100 }, () => ({ id: 'duplicate', type: 'end' })),
      ),
    );
    const large = graph(
      [goal('entry', [{ type: 'api', call_name: 'issue-budget-fixture' }]), ...manySequences],
      manySequences.map(({ id }) => edge('entry', id)),
    );
    const limited = await call('save_automation_draft', { id, revision: 4, graph: large });
    expect(limited).toMatchObject({
      valid: false,
      draft_revision: 5,
      editor_url: `/t/acme/automations/${id}`,
      issues_omitted: expect.any(Number),
    });
    expect(JSON.stringify(limited).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const issues = limited['issues'];
    expect(Array.isArray(issues) && issues.length + Number(limited['issues_omitted'])).toBe(999);
    expect(Number(limited['issues_omitted'])).toBeGreaterThan(0);

    const padded = graph(
      Array.from({ length: 60 }, (_, i) => ({
        id: `note-${i}`,
        type: 'note',
        text: 'a'.repeat(1_900),
        position: { x: 0, y: i * 120 },
      })),
      [],
    );
    const largeReceipt = await call('create_automation', { name: 'Large fixture', graph: padded });
    expect(largeReceipt['truncated']).toBeUndefined();
    expect(largeReceipt).toMatchObject({
      id: expect.any(String),
      status: 'draft',
      draft_revision: 1,
      draft_graph_omitted: true,
    });
    expect(largeReceipt).not.toHaveProperty('draft_graph');
    const largeId = String(largeReceipt['id']);
    expect(await call('update_automation', { id: largeId, name: 'Renamed fixture' })).toMatchObject(
      {
        id: largeId,
        name: 'Renamed fixture',
        draft_revision: 1,
        draft_graph_omitted: true,
      },
    );
    const full = await owner.get(`${BASE}/automations/${largeId}`);
    expect(full.status).toBe(200);
    expect(full.body['draft_graph']).toEqual(padded);
  } finally {
    await client.close();
  }
});

it('simulates after incrementing the projected score, without editing the contact or enrolling it', async () => {
  const creds = await owner.post('/api/t/acme/api-keys', {
    name: 'Simulation fixture',
    scopes: ['automations:read', 'contacts:read'],
  });
  expect(creds.status).toBe(201);
  const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Fixture', score_value: 45 });
  expect(contact.status).toBe(201);
  const contact_id = String(contact.body['id']);
  const draft = graph(
    [
      goal('g', [{ type: 'api', call_name: 'score-fixture' }]),
      seq('s', [
        { id: 'increase', type: 'set_field', field: 'score_value', mode: 'increment', value: 10 },
      ]),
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
              conditions: [{ type: 'field', field: 'score_value', operator: 'gte', value: 50 }],
            },
          },
        ],
      },
      seq('high', [{ id: 'end', type: 'end' }]),
    ],
    [edge('g', 's'), edge('s', 'd'), edge('d', 'high', 'high')],
  );
  const created = await owner.post(`${BASE}/automations`, { name: 'Simulation', graph: draft });
  expect(created.status).toBe(201);
  const id = String(created.body['id']);
  const { client, connect } = mcpClient(h, String(creds.body['key']), '2026');
  const arm = vi.spyOn(engine, 'arm');
  try {
    await connect();
    const result = await client.callTool({
      name: 'simulate_automation',
      arguments: { id, contact_id },
    });
    expect(result.isError).toBe(false);
    if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
      throw new Error('Expected a text tool result');
    expect(JSON.parse(result.content[0]['text'])).toMatchObject({
      stopped_reason: 'completed',
      path: [
        expect.objectContaining({ node_id: 'g' }),
        expect.objectContaining({ step_id: 'increase' }),
        expect.objectContaining({ node_id: 'd', branch: 'high' }),
        expect.objectContaining({ step_id: 'end' }),
      ],
    });
    expect((await owner.get(`${BASE}/contacts/${contact_id}`)).body['score_value']).toBe(45);
    expect((await owner.get(`${BASE}/automations/${id}/enrollments`)).body['data']).toEqual([]);
    expect(arm).not.toHaveBeenCalled();
  } finally {
    arm.mockRestore();
    await client.close();
  }
});

it('does not evaluate a sensitive branch for a scoped key and supports an explicit branch', async () => {
  const credentials = await owner.post('/api/t/acme/api-keys', {
    name: 'Restricted simulation',
    scopes: ['automations:read', 'contacts:read'],
  });
  expect(credentials.status).toBe(201);
  const field = await owner.post(`${BASE}/customFields/contacts`, {
    key: 'private_fixture',
    label: 'Private fixture',
    type: 'TEXT',
    sensitive: true,
    position: 0,
  });
  expect(field.status).toBe(201);
  const contact = await owner.post(`${BASE}/contacts`, {
    given_name: 'Fixture',
    custom_fields: { private_fixture: 'test-only-private-value' },
  });
  expect(contact.status).toBe(201);
  const draft = graph(
    [
      goal('g', [{ type: 'api', call_name: 'protected-fixture' }]),
      {
        id: 'd',
        type: 'decision',
        position: { x: 0, y: 0 },
        branches: [
          {
            id: 'positive',
            filter: {
              type: 'group',
              op: 'and',
              conditions: [
                { type: 'field', field: 'custom.private_fixture', operator: 'is_not_empty' },
              ],
            },
          },
        ],
      },
      seq('s', [{ id: 'end', type: 'end' }]),
    ],
    [edge('g', 'd'), edge('d', 's', 'positive')],
  );
  const created = await owner.post(`${BASE}/automations`, {
    name: 'Restricted fixture',
    graph: draft,
  });
  expect(created.status).toBe(201);
  const args = { id: created.body['id'], contact_id: contact.body['id'] };
  const scoped = mcpClient(h, String(credentials.body['key']), '2026');
  try {
    await scoped.connect();
    const undecided = await scoped.client.callTool({
      name: 'simulate_automation',
      arguments: args,
    });
    expect(undecided.isError).toBe(false);
    expect(JSON.stringify(undecided.content)).toContain('not_evaluated');
    expect(JSON.stringify(undecided.content)).not.toContain('test-only-private-value');
    const forced = await scoped.client.callTool({
      name: 'simulate_automation',
      arguments: { ...args, branch_choices: { d: 'positive' } },
    });
    expect(forced.isError).toBe(false);
    expect(JSON.stringify(forced.content)).toContain('Selected by branch_choices');
    expect(JSON.stringify(forced.content)).not.toContain('test-only-private-value');
  } finally {
    await scoped.client.close();
  }
});

it('preserves the path and stopping reason for a large simulated email sequence', async () => {
  const credentials = await owner.post('/api/t/acme/api-keys', {
    name: 'Large simulation fixture',
    scopes: ['automations:read', 'contacts:read'],
  });
  const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Fixture' });
  const sequences = Array.from({ length: 2 }, (_, j) =>
    seq(
      's' + j,
      Array.from({ length: 100 }, (_, i) => ({
        id: 'mail-' + (j * 100 + i),
        type: 'send_email',
        subject: 'Fixture '.repeat(62),
        template_id: 'template-fixture',
      })),
    ),
  );
  const draft = graph(
    [goal('g', [{ type: 'api', call_name: 'large-simulation' }]), ...sequences],
    [edge('g', 's0'), edge('s0', 's1')],
  );
  const automation = await owner.post(`${BASE}/automations`, {
    name: 'Large fixture',
    graph: draft,
  });
  expect(automation.status).toBe(201);
  const id = automation.body['id'];
  const contact_id = contact.body['id'];
  const raw = await owner.post(`${BASE}/automations/${id}/simulate`, { contact_id });
  expect(raw.status).toBe(200);
  expect(JSON.stringify(raw.body).length).toBeGreaterThan(MAX_RESULT_CHARS);
  const { client, connect } = mcpClient(h, String(credentials.body['key']), '2026');
  try {
    await connect();
    const calls = [
      { name: 'simulate_automation', arguments: { id, contact_id } },
      {
        name: 'call_operation',
        arguments: {
          id: 'crm.post_automations_id_simulate',
          path_params: { id },
          body: { contact_id },
        },
      },
    ];
    const outputs = [];
    for (const call of calls) {
      const simulated = await client.callTool(call);
      expect(simulated.isError).toBe(false);
      if (!Array.isArray(simulated.content) || simulated.content[0]?.['type'] !== 'text')
        throw new Error('Expected a text tool result');
      const payload = simulated.content[0]['text'];
      expect(payload.length, call.name).toBeLessThanOrEqual(MAX_RESULT_CHARS);
      const result = JSON.parse(payload);
      expect(result.stopped_reason).toBe('step_limit');
      expect(result.path).toHaveLength(200);
      expect(result.subjects_omitted).toBe(199);
      expect(result.path[1]).toMatchObject({
        step_id: 'mail-0',
        content: { template_id: 'template-fixture' },
      });
      expect(result.path[1].content).not.toHaveProperty('subject');
      outputs.push(result);
    }
    expect(outputs[0]).toEqual(outputs[1]);
  } finally {
    await client.close();
  }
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

it('blocks publication effects in both MCP paths, including a suspended version', async () => {
  const entry = goal('entry', [{ type: 'api', call_name: 'publish-policy-fixture' }]);
  const effectful = graph(
    [entry, seq('s', [{ id: 'mail', type: 'send_email', subject: 'Fixture', body: doc }])],
    [edge('entry', 's')],
  );
  const safe = graph([entry, seq('s', [{ id: 'end', type: 'end' }])], [edge('entry', 's')]);
  const fresh = await owner.post(`${BASE}/automations`, {
    name: 'Effectful draft',
    graph: effectful,
  });
  const internal = await owner.post(`${BASE}/automations`, { name: 'Internal draft', graph: safe });
  const old = await owner.post(`${BASE}/automations`, {
    name: 'Suspended fixture',
    graph: effectful,
  });
  expect(fresh.status).toBe(201);
  expect(internal.status).toBe(201);
  expect(old.status).toBe(201);
  const freshId = String(fresh.body['id']);
  const oldId = String(old.body['id']);
  const oldPath = `${BASE}/automations/${oldId}`;
  const published = await owner.post(`${oldPath}/publish`);
  expect(published.status).toBe(200);
  const { version } = publishResultSchema.parse(published.body);
  const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Suspended fixture' });
  const path = `${oldPath}/enrollments`;
  const enrolled = await owner.post(path, { contact_id: contact.body['id'], node_id: 's' });
  expect(enrolled.status).toBe(201);
  const enrollmentPath = `${path}/${enrolled.body['id']}`;
  expect((await owner.post(`${oldPath}/unpublish`)).status).toBe(200);
  expect(
    (await owner.request('PUT', `${oldPath}/draft`, { revision: 1, graph: safe })).status,
  ).toBe(200);
  expect((await owner.post(`${oldPath}/validate`)).body).toMatchObject({
    valid: true,
    draft_revision: 2,
    effects: [expect.objectContaining({ kind: 'internal' })],
  });

  for (const outbound of ['deny', 'confirm', 'allow'] as const) {
    const keyResult = await owner.post('/api/t/acme/api-keys', {
      name: `Publish fixture ${outbound}`,
      kind: 'agent',
      scopes: ['automations:publish'],
      policy: { publish: 'allow', outbound },
    });
    expect(keyResult.status).toBe(201);
    const { client, connect } = mcpClient(h, String(keyResult.body['key']), '2026');
    try {
      await connect();
      if (outbound === 'allow') {
        const published = await client.callTool({
          name: 'publish_automation',
          arguments: { id: oldId, expected_revision: 2 },
        });
        expect(published.isError).toBe(false);
        const resumed = await owner.get(enrollmentPath);
        expect(resumed.body).toMatchObject({
          version_id: version.id,
          positions: [expect.objectContaining({ status: 'scheduled' })],
        });
        const stopped = await client.callTool({
          name: 'unpublish_automation',
          arguments: { id: oldId },
        });
        expect(stopped.isError).toBe(false);
        expect((await owner.get(oldPath)).body['status']).toBe('inactive');
        continue;
      }
      for (const [id, revision, effectPath] of [
        [freshId, 1, 'draft.s.mail'],
        [oldId, 2, `versions.${version.id}.s.mail`],
      ] as const) {
        const cases = [
          {
            name: 'call_operation',
            arguments: {
              id: 'crm.post_automations_id_publish',
              path_params: { id },
              body: { expected_revision: revision },
            },
          },
          { name: 'publish_automation', arguments: { id, expected_revision: revision } },
        ];
        for (const request of cases) {
          const result = await client.callTool(request);
          expect(result.isError).toBe(true);
          if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
            throw new Error('Expected tool text');
          const response = JSON.parse(result.content[0]['text']);
          expect(response).toMatchObject({
            status: 403,
            error: 'forbidden',
            details: [
              {
                path: effectPath,
                message: expect.stringContaining(outbound === 'deny' ? 'disabled' : 'confirmation'),
              },
            ],
          });
          expect(response.message).toContain(`/t/acme/automations/${id}`);
        }
      }
      expect((await owner.get(`${BASE}/automations/${freshId}/versions`)).body).toEqual({
        data: [],
      });
      expect((await owner.get(`${oldPath}/versions`)).body['data']).toHaveLength(1);
      expect((await owner.get(oldPath)).body['status']).toBe('inactive');
      expect((await owner.get(enrollmentPath)).body).toMatchObject({
        version_id: version.id,
        positions: [expect.objectContaining({ status: 'suspended' })],
      });
      if (outbound === 'deny') {
        const result = await client.callTool({
          name: 'publish_automation',
          arguments: { id: internal.body['id'] },
        });
        expect(result.isError).toBe(false);
        expect((await owner.get(`${BASE}/automations/${internal.body['id']}`)).body['status']).toBe(
          'active',
        );
      }
    } finally {
      await client.close();
    }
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
          salesWorkspaceEnabled: false,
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
