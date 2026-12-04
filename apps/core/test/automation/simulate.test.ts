import { automationGraphSchema } from '@amable/api-types';
import { expect, it, vi } from 'vitest';
import { automationValidationData } from '../../src/automation/crm-validation';
import { simulateAutomation } from '../../src/automation/simulate';
import { automationRecipes } from '../../src/mcp/reference/automations';
import { createEngineHarness, edge, goal, graph, seq, tagStep } from './helpers';

it.each(automationRecipes)(
  'predicts the executed step path for $name',
  async ({ graph, settings }) => {
    const h = createEngineHarness();
    const contactId = h.contact('Fixture');
    const tagId = h.tag('Fixture');
    const draft = automationGraphSchema.parse({
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.type !== 'sequence'
          ? node
          : {
              ...node,
              steps: node.steps.map((step) =>
                step.type === 'apply_tag' ? { ...step, tag_ids: [tagId] } : step,
              ),
            },
      ),
    });
    let engineReads = 0;
    h.onCrmCall(() => {
      engineReads += 1;
    });
    h.setFetch(() => {
      throw new Error('Unexpected network request');
    });
    const simulated = await simulateAutomation({
      graph: draft,
      settings: settings ?? {},
      contact: h.tenant.op('contacts.get', { id: contactId }),
      now: h.clock.now,
      tenantTimeZone: 'UTC',
      protectedDates: new Set(),
      async match(filter, score) {
        return (
          automationValidationData(h.tenant.ctx(), {
            references: {},
            filters: [],
            match: {
              contact_id: contactId,
              filter,
              ...(score === undefined ? {} : { score }),
            },
          }).match ?? 'not_evaluated'
        );
      },
    });
    expect(engineReads).toBe(0);
    expect(h.emails).toEqual([]);
    expect(h.tagsOf(contactId)).toEqual([]);
    expect(h.tenant.op('contacts.get', { id: contactId }).score_value).toBe(0);

    const id = await h.publish(draft, settings);
    const enrolled = await h.op('automations.enroll', { id, data: { contact_id: contactId } });
    const steps = simulated.path.filter(({ step_id }) => step_id !== undefined);
    const observed = new Map<string, string>();
    async function readSteps() {
      const { log } = await h.op('automations.enrollment', { id, enrollmentId: enrolled.id });
      for (const entry of log) {
        if (entry.step_id !== null && (entry.kind === 'step_done' || entry.kind === 'step_skipped'))
          observed.set(entry.step_id, entry.at);
      }
    }
    await h.flush();
    await readSteps();
    for (const at of new Set(steps.map(({ at }) => Date.parse(at)))) {
      if (at > h.clock.now) await h.advance(at - h.clock.now);
      await readSteps();
    }
    const runtime = await h.op('automations.enrollment', { id, enrollmentId: enrolled.id });
    const loggedSteps = steps.filter(({ step_type }) => step_type !== 'end');
    expect([...observed]).toEqual(loggedSteps.map(({ step_id, at }) => [step_id, at]));
    const end = steps.find(({ step_type }) => step_type === 'end');
    if (end !== undefined) {
      const stats = await h.op('automations.stats', { id });
      expect(stats.nodes).toContainEqual(
        expect.objectContaining({ step_id: end.step_id, completed: 1 }),
      );
    }
    expect(runtime.status).toBe(
      simulated.stopped_reason === 'waiting_for_goal' ? 'active' : 'completed',
    );
  },
);

it.each([
  ['minimum meets the time', '2026-10-15T16:00:00.000Z', '18:00', '2026-10-16T16:00:00.000Z'],
  ['minimum passes the time', '2026-10-15T16:00:00.001Z', '18:00', '2026-10-17T16:00:00.000Z'],
  ['spring clock gap', '2026-03-28T00:00:00.000Z', '02:30', '2026-03-30T00:30:00.000Z'],
  ['first autumn occurrence', '2026-10-24T00:00:00.000Z', '02:30', '2026-10-25T00:30:00.000Z'],
  ['second autumn occurrence', '2026-10-24T00:45:00.000Z', '02:30', '2026-10-25T01:30:00.000Z'],
])('predicts and executes an exact-time delay when %s', async (_label, entered, time, expected) => {
  const h = createEngineHarness();
  h.clock.now = Date.parse(entered);
  const contactId = h.contact('Exact-time fixture');
  const done = h.tag('Delay elapsed');
  const contact = h.tenant.op('contacts.get', { id: contactId });
  h.clock.now = Date.parse(entered);
  const draft = graph(
    [
      goal('g', [{ type: 'api', call_name: 'exact-delay' }]),
      seq('s', [
        { id: 'delay', type: 'delay', duration: { amount: 1, unit: 'days' }, resume_at: { time } },
        tagStep('effect', done),
      ]),
    ],
    [edge('g', 's')],
  );
  const settings = { time_zone: 'Europe/Rome' };
  const simulated = await simulateAutomation({
    graph: draft,
    settings,
    contact,
    now: h.clock.now,
    tenantTimeZone: 'UTC',
    protectedDates: new Set(),
    match: () => Promise.resolve(false),
  });
  expect(simulated.path.find(({ step_id }) => step_id === 'delay')?.at).toBe(expected);
  expect(h.tagsOf(contactId)).toEqual([]);

  const id = await h.publish(draft, settings);
  h.clock.now = Date.parse(entered);
  const enrolled = await h.op('automations.enroll', { id, data: { contact_id: contactId } });
  await h.flush();
  const readEnrollment = () => h.op('automations.enrollment', { id, enrollmentId: enrolled.id });
  expect((await readEnrollment()).log).toContainEqual(
    expect.objectContaining({ step_id: 'delay', kind: 'step_waiting', data: { until: expected } }),
  );
  await h.advance(Date.parse(expected) - h.clock.now - 1);
  expect(h.tagsOf(contactId)).toEqual([]);
  await h.advance(60_001);
  await h.flush();
  expect(h.tagsOf(contactId)).toEqual([done]);
  const completed = await readEnrollment();
  expect(completed.status).toBe('completed');
  expect(
    completed.log.filter(({ step_id, kind }) => step_id === 'effect' && kind === 'step_done'),
  ).toHaveLength(1);
});

it.each([
  [false, '2026-10-16T07:00:00.000Z'],
  [true, '2026-10-16T13:00:00.000Z'],
])(
  'uses the same fallback and projected contact zone as the engine (%s)',
  async (update, expected) => {
    const h = createEngineHarness();
    const contactId = h.contact('Timezone fixture');
    h.tenant.db.run(
      'UPDATE crm_contacts SET time_zone = ? WHERE id = ?',
      'Invalid/Legacy',
      contactId,
    );
    const draft = graph(
      [
        goal('g', [{ type: 'api', call_name: 'zone-fixture' }]),
        seq('s', [
          ...(update
            ? [
                {
                  id: 'set-zone',
                  type: 'set_field' as const,
                  field: 'time_zone',
                  value: 'America/New_York',
                },
              ]
            : []),
          { id: 'implicit', type: 'wait_until', date: '2026-10-16', time: '09:00' },
          {
            id: 'explicit',
            type: 'wait_until',
            date: '2026-10-17',
            time: '09:00',
            time_zone: 'UTC',
          },
        ]),
      ],
      [edge('g', 's')],
    );
    const settings = { time_zone: 'Europe/Rome' };
    const result = await simulateAutomation({
      graph: draft,
      settings,
      contact: h.tenant.op('contacts.get', { id: contactId }),
      now: h.clock.now,
      tenantTimeZone: 'UTC',
      protectedDates: new Set(),
      match: () => Promise.resolve(false),
    });

    const observed = result.path
      .filter(({ step_type }) => step_type === 'wait_until')
      .map(({ at }) => at);
    expect(observed).toEqual([expected, '2026-10-17T09:00:00.000Z']);
    const id = await h.publish(draft, settings);
    const enrolled = await h.op('automations.enroll', { id, data: { contact_id: contactId } });
    await h.flush();
    for (const due of observed) await h.advance(Date.parse(due) - h.clock.now);
    const actual = await h.op('automations.enrollment', { id, enrollmentId: enrolled.id });
    expect(
      actual.log
        .filter(
          ({ step_id, kind }) =>
            kind === 'step_done' && ['implicit', 'explicit'].includes(step_id ?? ''),
        )
        .map(({ at }) => at),
    ).toEqual(observed);
  },
);

it.each([
  ['writer', 'reader', 'timer'],
  ['reader', 'timer', 'writer'],
])('does not resolve parallel score and time zone reads for fork order %j', async (...order) => {
  const h = createEngineHarness();
  const contactId = h.contact('Parallel fixture');
  const draft = graph(
    [
      goal('entry', [{ type: 'api', call_name: 'parallel-fixture' }]),
      seq('writer', [
        { id: 'set-score', type: 'set_field', field: 'score_value', value: 80 },
        { id: 'set-zone', type: 'set_field', field: 'time_zone', value: 'America/New_York' },
      ]),
      {
        id: 'reader',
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
      seq('timer', [
        {
          id: 'explicit-zone',
          type: 'wait_until',
          date: '2026-10-16',
          time: '09:00',
          time_zone: 'UTC',
        },
        { id: 'contact-zone', type: 'wait_until', date: '2026-10-17', time: '09:00' },
      ]),
    ],
    order.map((id) => edge('entry', id)),
  );
  const match = vi.fn((_filter, score: number | undefined) => Promise.resolve((score ?? 0) >= 50));
  const result = await simulateAutomation({
    graph: draft,
    settings: {},
    contact: h.tenant.op('contacts.get', { id: contactId }),
    now: h.clock.now,
    tenantTimeZone: 'UTC',
    protectedDates: new Set(),
    match,
  });
  expect(result.stopped_reason).toBe('not_evaluated');
  expect(result.path.find(({ node_id }) => node_id === 'reader')).toMatchObject({
    action: 'Decision',
    reason: expect.stringContaining('not evaluated'),
  });
  expect(result.path.find(({ node_id }) => node_id === 'reader')).not.toHaveProperty('branch');
  expect(match).not.toHaveBeenCalled();
  expect(result.path.find(({ step_id }) => step_id === 'explicit-zone')).toMatchObject({
    at: '2026-10-16T09:00:00.000Z',
  });
  expect(result.path.find(({ step_id }) => step_id === 'contact-zone')).toMatchObject({
    action: 'Timer not evaluated',
  });
});

it('bounds queued parallel positions even when a draft contains many empty paths', async () => {
  const h = createEngineHarness();
  const contactId = h.contact('Fanout fixture');
  const branches = Array.from({ length: 205 }, (_, i) => seq('s-' + i, []));
  const draft = graph(
    [goal('entry', [{ type: 'api', call_name: 'fanout-fixture' }]), ...branches],
    branches.map((node) => edge('entry', node.id)),
  );
  const result = await simulateAutomation({
    graph: draft,
    settings: {},
    contact: h.tenant.op('contacts.get', { id: contactId }),
    now: h.clock.now,
    tenantTimeZone: 'UTC',
    protectedDates: new Set(),
    match: () => Promise.resolve(false),
  });
  expect(result.path).toEqual([expect.objectContaining({ action: 'Start at goal' })]);
  expect(result.stopped_reason).toBe('step_limit');
});
