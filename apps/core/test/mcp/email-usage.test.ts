import type { EmailTemplate } from '@amable/api-types';
import { expect, it, vi } from 'vitest';
import type { CrmResult } from '../../src/crm/ops';
import * as render from '../../src/email/render';
import { edge, goal, graph, seq } from '../automation/helpers';
import { login } from '../helpers/harness';
import { sampleDoc } from '../email/helpers';
import { createEmailMcpHarness } from './email-helpers';

const BASE = '/api/v2/t/acme';

it('shows known broadcast and active automation usage only to scoped readers', async () => {
  const { h, tenant, creator, world, connect } = await createEmailMcpHarness();
  const snippet = await world.op('snippets.create', {
    key: 'greeting',
    name: 'Used snippet',
    body: 'Hello',
  });
  const template = await world.op('templates.create', {
    name: 'Used template',
    subject: '{{ snippets.greeting }}',
    body: { ...sampleDoc(), type: 'doc' },
    createdBy: creator.id,
  });
  const relatedTemplates = [template];
  for (let index = 0; index < 101; index++) {
    relatedTemplates.push(
      await world.op('templates.create', {
        name: `Related template ${index}`,
        subject: '{{ snippets.greeting }}',
        body: { type: 'doc' },
        createdBy: creator.id,
      }),
    );
  }
  const free = await world.op('templates.create', {
    name: 'Free template',
    subject: 'Hello',
    body: { ...sampleDoc(), type: 'doc' },
    createdBy: creator.id,
  });
  world.contact({ email: 'recipient@example.test', tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News')!;
  const draft = await world.op('broadcasts.create', {
    name: 'Scheduled broadcast',
    template_id: template.id,
    segment: { type: 'tags', match: 'any', tag_ids: [tag.id] },
    createdBy: creator.id,
  });
  await world.op('broadcasts.schedule', {
    id: draft.id,
    schedule: { mode: 'at', at: '2099-01-01T00:00:00Z' },
  });
  const engine = h.env.ENGINE.get(h.env.ENGINE.idFromName(tenant.id));
  const workflow = graph(
    [
      goal('goal', [{ type: 'api', call_name: 'fixture' }]),
      seq('sequence', [
        { id: 'send', type: 'send_email', template_id: template.id },
        { id: 'also-send', type: 'send_email', template_id: relatedTemplates.at(-1)!.id },
      ]),
    ],
    [edge('goal', 'sequence')],
  );
  const inactive = graph(
    [
      goal('goal', [{ type: 'api', call_name: 'fixture' }]),
      seq('sequence', [{ id: 'send', type: 'send_email', template_id: free.id }]),
    ],
    [edge('goal', 'sequence')],
  );
  const actor = { userId: creator.id };
  const saved = (await engine.automation(tenant.id, 'automations.create', actor, {
    name: 'Active campaign',
    graph: workflow,
  })) as CrmResult<{ id: string }>;
  if (!saved.ok) throw new Error('expected an automation');
  const automation = saved.value;
  expect(
    await engine.automation(tenant.id, 'automations.publish', actor, { id: automation.id }),
  ).toMatchObject({ ok: true });
  expect(
    await engine.automation(tenant.id, 'automations.create', actor, {
      name: 'Only a draft',
      graph: inactive,
    }),
  ).toMatchObject({ ok: true });

  const inline = [];
  const inlineCases: [string, { subject: string; body: EmailTemplate['body'] }][] = [
    ['Inline subject', { subject: '{{ snippets.greeting }}', body: { type: 'doc' } }],
    [
      'Inline body',
      {
        subject: 'Regular subject',
        body: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'liquidVariable', attrs: { path: 'snippets.greeting', label: 'Greeting' } },
              ],
            },
          ],
        },
      },
    ],
  ];
  for (const [name, content] of inlineCases) {
    const inlineGraph = graph(
      [
        goal('goal', [{ type: 'api', call_name: 'fixture' }]),
        seq('sequence', [{ id: 'send', type: 'send_email', ...content }]),
      ],
      [edge('goal', 'sequence')],
    );
    const value = (await engine.automation(tenant.id, 'automations.create', actor, {
      name,
      graph: inlineGraph,
    })) as CrmResult<{ id: string }>;
    if (!value.ok) throw new Error('expected an inline email automation');
    expect(
      await engine.automation(tenant.id, 'automations.publish', actor, { id: value.value.id }),
    ).toMatchObject({ ok: true });
    inline.push({ automation_id: value.value.id, name });
  }

  const owner = await login(h, creator.email);
  const uses = {
    broadcasts: [{ broadcast_id: draft.id, name: draft.name }],
    automations: [{ automation_id: automation.id, name: 'Active campaign' }],
  };
  const rest = await owner.get(`${BASE}/emailTemplates/${template.id}`);
  expect(rest.status).toBe(200);
  expect(rest.body.used_by).toEqual(uses);
  const engineLookups = vi.spyOn(h.env.ENGINE, 'get');
  const snippetUse = await owner.get(`${BASE}/emailSnippets/${snippet.id}`);
  expect(engineLookups).toHaveBeenCalledTimes(1);
  engineLookups.mockRestore();
  expect(snippetUse.body.used_by).toEqual({
    ...uses,
    automations: [...uses.automations, ...inline],
    templates: relatedTemplates.map(({ id, name }) => ({ template_id: id, name })),
  });
  const reader = await connect(['broadcasts:read', 'automations:read']);
  expect(await reader('get_email_template', { id: template.id, fields: ['used_by'] })).toEqual({
    isError: false,
    data: { used_by: uses },
  });
  expect(await reader('get_email_template', { id: free.id, fields: ['used_by'] })).toEqual({
    isError: false,
    data: { used_by: { broadcasts: [], automations: [] } },
  });
  const limited = await connect(['broadcasts:read']);
  expect(await limited('get_email_template', { id: template.id, fields: ['used_by'] })).toEqual({
    isError: false,
    data: { used_by: { broadcasts: uses.broadcasts } },
  });
  const limitedSnippet = await limited('call_operation', {
    id: 'email.get_email_snippets_id',
    path_params: { id: snippet.id },
  });
  expect(limitedSnippet).toMatchObject({
    isError: false,
    data: {
      used_by: {
        broadcasts: uses.broadcasts,
        templates: relatedTemplates.map(({ id, name }) => ({ template_id: id, name })),
      },
    },
  });
  expect(limitedSnippet.data.used_by).not.toHaveProperty('automations');
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('shows actual snippet variables and effective content of paused broadcasts', async () => {
  const { h, creator, world } = await createEmailMcpHarness();
  const snippet = await world.op('snippets.create', {
    key: 'offer',
    name: 'Fixture offer',
    body: 'Hello',
  });
  const unused = await world.op('snippets.create', {
    key: 'unused',
    name: 'Unused fixture',
    body: 'Hello',
  });
  const body = {
    type: 'doc' as const,
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'liquidVariable', attrs: { path: 'snippets.offer', label: 'Fixture offer' } },
          { type: 'text', text: 'Documentation refers to snippets.unused' },
        ],
      },
    ],
  };
  const template = await world.op('templates.create', {
    name: 'With snippet',
    subject: 'Hello',
    body,
    createdBy: creator.id,
  });
  world.contact({ email: 'recipient@example.test', tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News')!;
  const segment = { type: 'tags', match: 'any', tag_ids: [tag.id] } as const;
  for (const [name, content] of [
    ['Paused direct', { body }],
    ['Paused template', { template_id: template.id }],
    [
      'Override without snippet',
      { template_id: template.id, body: { ...sampleDoc(), type: 'doc' } },
    ],
  ] as const) {
    const b = await world.op('broadcasts.create', {
      name,
      ...content,
      subject: 'Hello',
      segment: { ...segment, tag_ids: [tag.id] },
      createdBy: creator.id,
    });
    await world.op('broadcasts.schedule', { id: b.id, schedule: { mode: 'now' } });
    await world.op('broadcasts.pause', { id: b.id });
  }
  const owner = await login(h, creator.email);
  const rest = await owner.get(`${BASE}/emailSnippets/${snippet.id}`);
  expect(rest).toMatchObject({
    status: 200,
    body: {
      used_by: {
        templates: [{ template_id: template.id, name: template.name }],
        broadcasts: [{ name: 'Paused direct' }, { name: 'Paused template' }],
        automations: [],
      },
    },
  });
  expect(await owner.get(`${BASE}/emailSnippets/${unused.id}`)).toMatchObject({
    status: 200,
    body: { used_by: { templates: [], broadcasts: [], automations: [] } },
  });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('reads a shared template body once and bounds body rows for inline broadcasts', async () => {
  const { h, creator, world } = await createEmailMcpHarness();
  const snippet = await world.op('snippets.create', { key: 'offer', name: 'Offer', body: 'Hello' });
  const sharedText = 'Shared fixture '.repeat(512);
  const template = await world.op('templates.create', {
    name: 'Shared template',
    subject: '{{ snippets.offer }}',
    body: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: sharedText }] }],
    },
    createdBy: creator.id,
  });
  const expected = [];
  for (let index = 0; index < 480; index++) {
    const subject = index === 0 ? 'No reference' : index < 120 ? '{{ snippets.offer }} again' : '';
    const broadcast = await world.op('broadcasts.create', {
      name: `Shared broadcast ${index}`,
      template_id: template.id,
      subject,
      createdBy: creator.id,
    });
    if (index !== 0) expected.push({ broadcast_id: broadcast.id, name: broadcast.name });
  }
  for (let index = 0; index < 35; index++) {
    const broadcast = await world.op('broadcasts.create', {
      name: `Inline broadcast ${index}`,
      subject: '{{ snippets.offer }}',
      template_id: template.id,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Inline source' }] }],
      },
      createdBy: creator.id,
    });
    expected.push({ broadcast_id: broadcast.id, name: broadcast.name });
  }
  const plain = await world.op('templates.create', {
    name: 'Template without a snippet',
    subject: 'Regular subject',
    body: { type: 'doc' },
    createdBy: creator.id,
  });
  const overrideOnly = await world.op('broadcasts.create', {
    name: 'Usage only in the subject override',
    template_id: plain.id,
    subject: '{{ snippets.offer }}',
    createdBy: creator.id,
  });
  expected.push({ broadcast_id: overrideOnly.id, name: overrideOnly.name });
  world.deps.db.run(
    "UPDATE mail_broadcasts SET status = 'paused' WHERE template_id IN (?, ?)",
    template.id,
    plain.id,
  );

  const owner = await login(h, creator.email);
  const compile = vi.spyOn(render, 'compileDocument');
  const reads = vi.spyOn(world.deps.db, 'all');
  try {
    const rest = await owner.get(`${BASE}/emailSnippets/${snippet.id}`);
    expect(rest).toMatchObject({
      status: 200,
      body: {
        used_by: {
          templates: [{ template_id: template.id, name: template.name }],
          broadcasts: expected,
          automations: [],
        },
      },
    });
    const bodyBatches = reads.mock.results
      .map(({ value }) =>
        (value as { body?: string; subject?: string }[]).filter(
          ({ body, subject }) => typeof body === 'string' && typeof subject === 'string',
        ),
      )
      .filter((batch) => batch.length > 0);
    expect(bodyBatches.flat().filter(({ body }) => body?.includes(sharedText))).toHaveLength(1);
    expect(compile).toHaveBeenCalledTimes(37);
    expect(bodyBatches.flat()).toHaveLength(37);
    expect(Math.max(...bodyBatches.map((batch) => batch.length))).toBeLessThan(35);
  } finally {
    compile.mockRestore();
    reads.mockRestore();
  }
  expect(world.alarms).toEqual([]);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
