import type { Step } from '@amable/api-types';
import { generateApiKey } from '@amable/auth';
import { expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import type { CrmResult } from '../../src/crm/ops';
import { edge, goal, graph, seq } from '../automation/helpers';
import { login } from '../helpers/harness';
import { createEmailMcpHarness } from './email-helpers';
import { mcpClient } from './helpers';

const BASE = '/api/v2/t/acme';
const edit = { subject: 'Updated fixture' };

async function setup(withAutomationRead = false) {
  const fixture = await createEmailMcpHarness();
  const { h, creator, tenant, world } = fixture;
  const template = await world.op('templates.create', {
    name: 'Template fixture',
    subject: 'Fixture subject',
    body: { type: 'doc' },
    createdBy: creator.id,
  });
  const snippet = await world.op('snippets.create', {
    key: 'offer',
    name: 'Snippet fixture',
    body: 'Fixture',
  });
  const broadcast = await world.op('broadcasts.create', {
    name: 'Private fixture broadcast',
    template_id: template.id,
    createdBy: creator.id,
  });
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Fixture writer',
    prefix,
    hash,
    scopes: withAutomationRead ? ['templates:write', 'automations:read'] : ['templates:write'],
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
  });
  const restricted = mcpClient(h, key, '2026');
  await restricted.connect();
  return { ...fixture, template, snippet, broadcast, restricted };
}

async function invoke(
  client: Awaited<ReturnType<typeof setup>>['restricted']['client'],
  name: string,
  args: Record<string, unknown>,
) {
  const reply = await client.callTool({ name, arguments: args });
  const [content] = reply.content;
  if (content?.type !== 'text') throw new Error('Expected the usage result in text');
  return { isError: reply.isError, data: JSON.parse(content.text) };
}

it('refuses protected edits when queue references are unknown and redacts known uses by scope', async () => {
  const { h, creator, world, template, snippet, broadcast, restricted, connect } = await setup();
  const contactId = world.contact({ email: 'queue-fixture@example.test' });
  const queued = await world.op('messages.sendSingle', {
    contactId,
    userId: creator.id,
    data: { template_id: template.id },
  });
  const pendingQueue = structuredClone(world.queue);
  expect(pendingQueue).toMatchObject([
    { id: queued.request_id, contactId, content: { templateId: template.id } },
  ]);
  const engineReads = vi.spyOn(h.env.ENGINE, 'get');
  try {
    const before = await invoke(restricted.client, 'update_email_template', {
      id: template.id,
      body: edit,
    });
    expect(before).toMatchObject({
      isError: true,
      data: { status: 409, error: 'usage_unverified', used_by: {} },
    });

    world.deps.db.run("UPDATE mail_broadcasts SET status = 'paused' WHERE id = ?", broadcast.id);
    expect(
      await invoke(restricted.client, 'update_email_template', {
        id: template.id,
        body: edit,
      }),
    ).toEqual(before);
    expect(
      await invoke(restricted.client, 'call_operation', {
        id: 'email.patch_email_templates_id',
        path_params: { id: template.id },
        body: { ...edit, if_unused: false },
      }),
    ).toEqual(before);
    expect(
      await invoke(restricted.client, 'call_operation', {
        id: 'email.patch_email_snippets_id',
        path_params: { id: snippet.id },
        body: { name: 'Changed' },
      }),
    ).toMatchObject({ isError: true, data: { status: 409, error: 'usage_unverified' } });
    expect(
      await invoke(restricted.client, 'call_operation', {
        id: 'email.delete_email_snippets_id',
        path_params: { id: snippet.id },
      }),
    ).toMatchObject({ isError: true, data: { status: 409, error: 'usage_unverified' } });
    expect(engineReads).not.toHaveBeenCalled();
  } finally {
    engineReads.mockRestore();
    await restricted.client.close();
  }
  expect(await world.op('templates.get', { id: template.id })).toEqual(template);
  expect(await world.op('snippets.get', { id: snippet.id })).toEqual(snippet);

  const owner = await login(h, creator.email);
  const known = await owner.patch(`${BASE}/emailTemplates/${template.id}`, {
    ...edit,
    if_unused: true,
  });
  expect(known).toMatchObject({
    status: 409,
    body: {
      error: 'in_use',
      used_by: { broadcasts: [{ broadcast_id: broadcast.id, name: broadcast.name }] },
    },
  });
  const allowed = await connect(['templates:write'], { outbound: 'allow', irreversible: 'allow' });
  expect(await allowed('update_email_template', { id: template.id, body: edit })).toMatchObject({
    isError: false,
    data: edit,
  });
  expect(
    await allowed('call_operation', {
      id: 'email.delete_email_snippets_id',
      path_params: { id: snippet.id },
    }),
  ).toMatchObject({ isError: false, data: { deleted: true } });
  expect(world.queue).toEqual(pendingQueue);
  expect(world.provider.sent).toEqual([]);
});

it('refuses to mutate a draft when a usage lookup crosses an active-reference change', async () => {
  const { h, world, template, broadcast, restricted } = await setup(true);
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pass = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realGet = h.env.ENGINE.get.bind(h.env.ENGINE);
  vi.spyOn(h.env.ENGINE, 'get').mockImplementation((id) => {
    const stub = realGet(id);
    return new Proxy(stub, {
      get(target, key, receiver) {
        if (key !== 'automation') return Reflect.get(target, key, receiver);
        return async (...args: Parameters<typeof stub.automation>) => {
          const stale = await stub.automation(...args);
          entered();
          await pass;
          return stale;
        };
      },
    });
  });
  try {
    const pending = invoke(restricted.client, 'update_email_template', {
      id: template.id,
      body: { ...edit, if_unused: true },
    });
    const first = await Promise.race([
      waiting.then(() => 'waiting'),
      pending.then(() => 'settled'),
    ]);
    expect(first).toBe('waiting');
    world.deps.db.run("UPDATE mail_broadcasts SET status = 'paused' WHERE id = ?", broadcast.id);
    release();
    expect(await pending).toMatchObject({
      isError: true,
      data: { status: 409, error: 'usage_unverified' },
    });
  } finally {
    release();
    vi.restoreAllMocks();
    await restricted.client.close();
  }
  expect(await world.op('templates.get', { id: template.id })).toEqual(template);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('reveals only inline snippet references to a writer who can read automations alone', async () => {
  const { h, tenant, creator, world, template, snippet, restricted } = await setup(true);
  await world.op('templates.update', {
    id: template.id,
    data: { subject: '{{ snippets.offer }}' },
  });
  const engine = h.env.ENGINE.get(h.env.ENGINE.idFromName(tenant.id));
  const actor = { userId: creator.id };
  async function publish(name: string, step: Step) {
    const draft = graph(
      [goal('goal', [{ type: 'api', call_name: 'fixture' }]), seq('sequence', [step])],
      [edge('goal', 'sequence')],
    );
    const created = (await engine.automation(tenant.id, 'automations.create', actor, {
      name,
      graph: draft,
    })) as CrmResult<{ id: string }>;
    if (!created.ok) throw new Error('expected a fixture automation');
    expect(
      await engine.automation(tenant.id, 'automations.publish', actor, { id: created.value.id }),
    ).toMatchObject({ ok: true });
    return { automation_id: created.value.id, name };
  }
  const input = {
    id: 'email.delete_email_snippets_id',
    path_params: { id: snippet.id },
  };
  try {
    const before = await invoke(restricted.client, 'call_operation', input);
    expect(before).toMatchObject({
      isError: true,
      data: { status: 409, error: 'usage_unverified', used_by: { automations: [] } },
    });
    const indirect = await publish('Uses the hidden template', {
      id: 'send',
      type: 'send_email',
      template_id: template.id,
    });
    expect(await invoke(restricted.client, 'call_operation', input)).toEqual(before);
    const inline = await publish('Uses the snippet inline', {
      id: 'send',
      type: 'send_email',
      subject: '{{ snippets.offer }}',
      body: { type: 'doc' },
    });
    const result = await invoke(restricted.client, 'call_operation', input);
    expect(result).toMatchObject({ isError: true, data: { status: 409, error: 'in_use' } });
    expect(result.data.used_by).toEqual({ automations: [inline] });
    const owner = await login(h, creator.email);
    expect(await owner.get(`${BASE}/emailSnippets/${snippet.id}`)).toMatchObject({
      status: 200,
      body: { used_by: { automations: [indirect, inline] } },
    });
  } finally {
    await restricted.client.close();
  }
  expect(await world.op('snippets.get', { id: snippet.id })).toEqual(snippet);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('protects snippet creation when queued email may already read its key', async () => {
  const { h, tenant, creator, world, restricted, connect } = await setup();
  const body = { key: 'queued_offer', name: 'Queued offer fixture', body: 'Fixture text' };
  const id = 'email.post_email_snippets';
  const starting = await world.op('snippets.list', {});
  try {
    const contactId = world.contact({ email: 'waiting@example.test' });
    const queued = await world.op('messages.sendSingle', {
      contactId,
      userId: creator.id,
      data: { subject: '{{ snippets.queued_offer }}', body: { type: 'doc' } },
    });
    const waiting = structuredClone(world.queue);
    expect(waiting).toMatchObject([
      { id: queued.request_id, contactId, content: { subject: '{{ snippets.queued_offer }}' } },
    ]);
    const initial = await invoke(restricted.client, 'call_operation', { id, body });
    expect(initial).toMatchObject({
      isError: true,
      data: { status: 409, error: 'usage_unverified', used_by: {} },
    });
    expect(
      await invoke(restricted.client, 'call_operation', {
        id,
        body: { ...body, key: 'unreferenced_offer' },
      }),
    ).toEqual(initial);
    expect(
      await invoke(restricted.client, 'call_operation', {
        id,
        body: { ...body, if_unused: false },
      }),
    ).toEqual(initial);
    expect(await world.op('snippets.list', {})).toEqual(starting);
    expect(world.queue).toEqual(waiting);

    const outbound = await connect(['templates:write'], true);
    expect(await outbound('call_operation', { id, body })).toMatchObject({
      isError: false,
      data: { key: body.key, name: body.name },
    });

    const standard = await generateApiKey();
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Standard snippet fixture',
      prefix: standard.prefix,
      hash: standard.hash,
      scopes: ['templates:write'],
      createdBy: creator.id,
      now: h.clock.now,
      kind: 'api',
    });
    const api = h.client();
    const auth = { authorization: `Bearer ${standard.key}` };
    expect(
      await api.post(`${BASE}/emailSnippets`, { ...body, key: 'standard_rest' }, auth),
    ).toMatchObject({ status: 201, body: { key: 'standard_rest' } });
    const sdk = mcpClient(h, standard.key, '2026');
    try {
      await sdk.connect();
      expect(
        await invoke(sdk.client, 'call_operation', {
          id,
          body: { ...body, key: 'standard_mcp' },
        }),
      ).toMatchObject({ isError: false, data: { key: 'standard_mcp' } });
    } finally {
      await sdk.client.close();
    }
    expect(world.queue).toEqual(waiting);
  } finally {
    await restricted.client.close();
  }
  expect(world.alarms).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
