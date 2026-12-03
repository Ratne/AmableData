import { automationGraphSchema } from '@amable/api-types';
import type { EmailSendRequest } from '@amable/core';
import { expect, it } from 'vitest';
import type { AutomationEngine } from '../../src/automation/engine';
import { DAY, edge, fakeEngineNamespace, goal, graph, seq } from '../automation/helpers';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { mcpClient } from './helpers';

const BASE = '/api/v2/t/acme';

async function fixture() {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const emails: EmailSendRequest[] = [];
  let engine: AutomationEngine;
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock, (instance) => {
    engine = instance;
    instance.ports.email.send = (email) => {
      emails.push(email);
      return Promise.resolve();
    };
  });
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'workflow-owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  await stepUp(h, owner);
  const scopes = [
    'automations:read',
    'automations:write',
    'automations:publish',
    'contacts:read',
    'contacts:write',
    'tags:write',
    'tasks:read',
  ];
  return {
    h,
    owner,
    emails,
    userId: user.id,
    get engine() {
      return engine;
    },
    async connect(restricted = false) {
      const key = await owner.post('/api/t/acme/api-keys', {
        name: 'Workflow fixture',
        scopes,
        ...(restricted ? { kind: 'agent', policy: { publish: 'deny', outbound: 'deny' } } : {}),
      });
      expect(key.status).toBe(201);
      const { client, connect } = mcpClient(h, String(key.body['key']), '2026');
      await connect();
      return {
        close: () => client.close(),
        async call(name: string, args: Record<string, unknown>, isError = false) {
          const result = await client.callTool({ name, arguments: args });
          expect(result.isError).toBe(isError);
          if (!Array.isArray(result.content) || result.content[0]?.['type'] !== 'text')
            throw new Error('Expected tool text');
          return JSON.parse(result.content[0]['text']) as Record<string, unknown>;
        },
      };
    },
  };
}

const publishOperation = (id: string, expected_revision: number) => ({
  id: 'crm.post_automations_id_publish',
  path_params: { id },
  body: { expected_revision },
});

it('authors a tag welcome from the MCP recipe and keeps an active enrollment on its version', async () => {
  const f = await fixture();
  const mcp = await f.connect();
  try {
    const reference = await mcp.call('describe_automation_builder', { topic: 'recipes' });
    expect(Array.isArray(reference)).toBe(true);
    const [welcome] = reference as unknown as Array<{ graph: unknown; settings: unknown }>;
    const tag = await f.owner.post(`${BASE}/tags`, { name: 'Welcome fixture' });
    expect(tag.status).toBe(201);
    const tagIds = [String(tag.body['id'])];
    const candidate = automationGraphSchema.parse(welcome!.graph);
    const draft = automationGraphSchema.parse({
      ...candidate,
      nodes: candidate.nodes.map((node) =>
        node.type === 'goal'
          ? { ...node, triggers: [{ type: 'tag_applied', tag_ids: tagIds }] }
          : node,
      ),
    });
    const created = await mcp.call('create_automation', {
      name: 'Welcome fixture',
      graph: draft,
      settings: welcome!.settings,
    });
    const id = String(created['id']);
    const contact = await mcp.call('create_contact', {
      given_name: 'Fixture',
      emails: [{ email: 'welcome@example.test' }],
    });
    expect(await mcp.call('validate_automation', { id })).toMatchObject({
      valid: true,
      draft_revision: 1,
    });
    expect(await mcp.call('simulate_automation', { id, contact_id: contact['id'] })).toMatchObject({
      stopped_reason: 'completed',
    });
    expect(await mcp.call('publish_automation', { id, expected_revision: 1 })).toMatchObject({
      automation: { status: 'active' },
      version: { number: 1 },
    });
    await mcp.call('tag_contact', { id: contact['id'], tag_ids: tagIds });
    await f.engine.kick();
    await f.engine.runDue();
    expect(f.emails.map(({ content }) => content.subject)).toEqual(['Welcome']);
    const previous = await mcp.call('list_automation_enrollments', {
      id,
      contact_id: contact['id'],
    });
    const [enrollment] = previous['data'] as Array<{ version_id: string }>;
    expect(enrollment?.version_id).toBeTruthy();

    const revised = {
      ...draft,
      nodes: draft.nodes.map((node) =>
        node.type !== 'sequence'
          ? node
          : {
              ...node,
              steps: node.steps.map((step) =>
                step.type === 'send_email' && step.id === 'step-follow-up'
                  ? { ...step, subject: 'Updated fixture' }
                  : step,
              ),
            },
      ),
    };
    expect(
      await mcp.call('save_automation_draft', { id, revision: 1, graph: revised }),
    ).toMatchObject({ draft_revision: 2 });
    expect(await mcp.call('publish_automation', { id, expected_revision: 2 })).toMatchObject({
      version: { number: 2 },
    });
    f.h.clock.advance(DAY);
    await f.engine.runDue();
    expect(f.emails.map(({ content }) => content.subject)).toEqual(['Welcome', 'Getting started']);
    const current = await mcp.call('list_automation_enrollments', {
      id,
      contact_id: contact['id'],
    });
    expect(current['data']).toEqual([
      expect.objectContaining({ version_id: enrollment!.version_id, status: 'completed' }),
    ]);
    expect((await mcp.call('get_automation_stats', { id }))['enrollments']).toMatchObject({
      completed: 1,
    });
  } finally {
    await mcp.close();
  }
});

it('predicts a form score branch and creates a task for the contact owner in the fake runtime', async () => {
  const f = await fixture();
  const mcp = await f.connect();
  try {
    const contact = await mcp.call('create_contact', {
      given_name: 'Fixture',
      score_value: 45,
      owner_id: f.userId,
    });
    const formId = 'form-fixture';
    const draft = graph(
      [
        goal('form', [{ type: 'form_submitted', form_ids: [formId] }]),
        seq('score', [
          { id: 'increase', type: 'set_field', field: 'score_value', mode: 'increment', value: 10 },
        ]),
        {
          id: 'route',
          type: 'decision',
          position: { x: 0, y: 0 },
          branches: [
            {
              id: 'qualified',
              filter: {
                type: 'group',
                op: 'and',
                conditions: [{ type: 'field', field: 'score_value', operator: 'gte', value: 50 }],
              },
            },
          ],
        },
        seq('task', [
          {
            id: 'follow-up',
            type: 'create_task',
            title: 'Follow up with fixture',
            assign_to: 'contact_owner',
          },
        ]),
      ],
      [edge('form', 'score'), edge('score', 'route'), edge('route', 'task', 'qualified')],
    );
    const created = await mcp.call('create_automation', { name: 'Form fixture', graph: draft });
    const id = String(created['id']);
    const contactId = String(contact['id']);
    expect(await mcp.call('simulate_automation', { id, contact_id: contactId })).toMatchObject({
      path: expect.arrayContaining([
        expect.objectContaining({ node_id: 'route', branch: 'qualified' }),
      ]),
    });
    await mcp.call('call_operation', publishOperation(id, 1));
    await f.engine.ingest([
      {
        type: 'form.submitted',
        id: 'synthetic-submission',
        occurredAt: new Date(f.h.clock.now).toISOString(),
        payload: { contactId, formId, submissionId: 'fixture' },
      },
    ]);
    await f.engine.runDue();
    expect((await mcp.call('list_tasks', { contact_id: contactId }))['data']).toEqual([
      expect.objectContaining({ title: 'Follow up with fixture', assigned_to: f.userId }),
    ]);
  } finally {
    await mcp.close();
  }
});

it('allows a prepare-only key to simulate and rejects publication of the draft', async () => {
  const f = await fixture();
  const mcp = await f.connect(true);
  try {
    const contact = await f.owner.post(`${BASE}/contacts`, { given_name: 'Fixture' });
    const draft = graph(
      [
        goal('g', [{ type: 'api', call_name: 'prepare-only' }]),
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('g', 's')],
    );
    const created = await mcp.call('create_automation', {
      name: 'Prepare-only fixture',
      graph: draft,
    });
    const id = String(created['id']);
    expect(await mcp.call('validate_automation', { id })).toMatchObject({ valid: true });
    expect(
      await mcp.call('simulate_automation', { id, contact_id: contact.body['id'] }),
    ).toMatchObject({ stopped_reason: 'completed' });
    expect(await mcp.call('call_operation', publishOperation(id, 1), true)).toMatchObject({
      error: 'risk_class_disabled',
      class: 'publish',
    });
    expect(await mcp.call('get_automation', { id, fields: 'metadata' })).toMatchObject({
      status: 'draft',
      published_version: null,
    });
    expect(f.emails).toEqual([]);
  } finally {
    await mcp.close();
  }
});
