import { validationResultSchema } from '@amable/api-types';
import { beforeAll, expect, it } from 'vitest';
import { maskCredentialText } from '../../src/mcp/result';
import { MAX_RESULT_CHARS } from '../../src/mcp/tools';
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

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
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
