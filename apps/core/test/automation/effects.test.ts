import { STEP_TYPES, automationGraphSchema } from '@amable/api-types';
import { expect, it } from 'vitest';
import { requirePublishEffects } from '../../src/automation/effects';
import { validateGraph } from '../../src/automation/validate';
import { createEngineHarness, doc, edge, goal, graph, seq } from './helpers';

it('returns an effect in graph order for every step type and the DA-40 class for each effect', () => {
  const steps = [
    { type: 'delay', duration: { amount: 1, unit: 'hours' } },
    { type: 'wait_until', date: '2030-01-01', time: '09:00' },
    { type: 'field_timer', field: 'birthday' },
    { type: 'send_email', template_id: 'template' },
    { type: 'apply_tag', tag_ids: ['tag'] },
    { type: 'remove_tag', tag_ids: ['tag'] },
    { type: 'add_note', body: { type: 'doc', content: [{ type: 'paragraph' }] } },
    { type: 'create_task', title: 'Follow up' },
    {
      type: 'create_appointment',
      title: 'Review',
      start_in: { amount: 1, unit: 'hours' },
      duration_minutes: 30,
    },
    { type: 'set_field', field: 'score_value', value: 1 },
    { type: 'assign_owner', user_ids: ['user'] },
    { type: 'create_opportunity', title: 'Review' },
    { type: 'start_sales', title: 'Sales lead', interest_key: 'course' },
    { type: 'move_opportunity_stage', pipeline_id: 'pipeline', stage_id: 'stage' },
    { type: 'create_order', items: [{ product_id: 'product', quantity: 1 }] },
    { type: 'cancel_subscription' },
    { type: 'http_request', method: 'GET', url: 'https://example.test/fixture' },
    { type: 'javascript', code: 'return null', inputs: {}, outputs: [] },
    { type: 'app_action', app_id: 'test-app', action_key: 'echo', input: {} },
    { type: 'add_to_sequence', automation_id: 'automation', node_id: 'sequence' },
    { type: 'remove_from_sequence', automation_id: 'automation' },
    { type: 'send_signature_request', template_id: 'signature' },
    { type: 'end' },
  ];
  const graph = automationGraphSchema.parse({
    schema_version: 1,
    nodes: [
      {
        type: 'goal',
        id: 'entry',
        position: { x: 0, y: 0 },
        triggers: [{ type: 'api', call_name: 'fixture' }],
      },
      {
        type: 'sequence',
        id: 'sequence',
        position: { x: 200, y: 0 },
        steps: steps.map((step) => ({ id: step.type, ...step })),
      },
    ],
    edges: [{ id: 'edge', source: 'entry', target: 'sequence' }],
  });
  const result = validateGraph(
    graph,
    {},
    { automationId: 'automation', lookup: () => ({ graph }) },
  );
  expect(result.valid).toBe(true);
  expect(result.effects.map(({ step_type }) => step_type)).toEqual([...STEP_TYPES]);
  expect(
    result.effects.map(({ node_id, step_id, step_type }) => [node_id, step_id, step_type]),
  ).toEqual(STEP_TYPES.map((type) => ['sequence', type, type]));
  expect(
    Object.fromEntries(
      result.effects
        .filter(({ kind }) => kind !== 'internal')
        .map(({ step_type, kind }) => [step_type, kind]),
    ),
  ).toEqual({
    send_email: 'outbound',
    apply_tag: 'outbound',
    remove_tag: 'outbound',
    add_note: 'outbound',
    create_task: 'outbound',
    create_appointment: 'outbound',
    set_field: 'outbound',
    assign_owner: 'outbound',
    create_opportunity: 'outbound',
    start_sales: 'outbound',
    move_opportunity_stage: 'outbound',
    create_order: 'irreversible',
    cancel_subscription: 'money',
    javascript: 'admin',
    http_request: 'admin',
    app_action: 'admin',
    add_to_sequence: 'outbound',
    send_signature_request: 'outbound',
  });
  expect(() =>
    requirePublishEffects({ publish: 'allow', outbound: 'allow' }, [
      { path: 'draft', effects: result.effects },
    ]),
  ).toThrow(/irreversible is disabled, money is disabled, admin is disabled/);
});

it('checks an old version that can resume from a waiting goal after reactivation', async () => {
  const h = createEngineHarness();
  const entry = goal('entry', [{ type: 'api', call_name: 'waiting-entry-fixture' }]);
  const id = await h.publish(
    graph(
      [
        entry,
        seq('prepare', [{ id: 'timer', type: 'delay', duration: { amount: 0, unit: 'hours' } }]),
        goal('resume', [{ type: 'api', call_name: 'waiting-resume-fixture' }], {
          accept: 'enrolled_only',
        }),
        seq('send', [{ id: 'mail', type: 'send_email', subject: 'Fixture', body: doc }]),
      ],
      [edge('entry', 'prepare'), edge('prepare', 'resume'), edge('resume', 'send')],
    ),
  );
  const enrollment = await h.op('automations.enroll', {
    id,
    data: { contact_id: h.contact('Waiting fixture'), node_id: 'prepare' },
  });
  await h.flush();
  await h.op('automations.unpublish', { id });
  const readEnrollment = () => h.op('automations.enrollment', { id, enrollmentId: enrollment.id });
  expect((await readEnrollment()).positions).toEqual([
    expect.objectContaining({ status: 'waiting' }),
  ]);

  await h.op('automations.saveDraft', {
    id,
    data: {
      revision: 1,
      graph: graph([entry, seq('s', [{ id: 'end', type: 'end' }])], [edge('entry', 's')]),
    },
  });
  await expect(
    h.op('automations.publish', {
      id,
      expected_revision: 2,
      publishPolicy: { publish: 'allow', outbound: 'deny' },
    }),
  ).rejects.toMatchObject({
    shape: {
      code: 'forbidden',
      details: [expect.objectContaining({ path: `versions.${enrollment.version_id}.send.mail` })],
    },
  });
  expect((await h.op('automations.get', { id })).status).toBe('inactive');
  expect((await readEnrollment()).positions).toEqual([
    expect.objectContaining({ status: 'waiting' }),
  ]);
  expect(h.emails).toEqual([]);
});

it('rejects publication when the inspected state or restarting versions change at the same revision', async () => {
  const h = createEngineHarness();
  const id = await h.publish(
    graph(
      [
        goal('entry', [{ type: 'api', call_name: 'publication-state-fixture' }]),
        seq('s', [{ id: 'end', type: 'end' }]),
      ],
      [edge('entry', 's')],
    ),
  );
  const contactId = h.contact('Publication state fixture');
  await h.op('automations.enroll', { id, data: { contact_id: contactId, node_id: 's' } });
  const active = await h.op('automations.publicationCandidate', { id });
  await h.op('automations.unpublish', { id });
  const inactive = await h.op('automations.publicationCandidate', { id });
  expect(inactive.draftRevision).toBe(active.draftRevision);
  expect(inactive.state.restartingVersionIds).toHaveLength(1);
  await expect(
    h.op('automations.publish', {
      id,
      expected_revision: active.draftRevision,
      expectedPublication: active.state,
    }),
  ).rejects.toMatchObject({ shape: { code: 'conflict' } });

  await h.op('automations.removeContact', { id, contactId });
  const withoutPositions = await h.op('automations.publicationCandidate', { id });
  expect(withoutPositions.draftRevision).toBe(inactive.draftRevision);
  expect(withoutPositions.state).toMatchObject({ status: 'inactive', restartingVersionIds: [] });
  await expect(
    h.op('automations.publish', {
      id,
      expected_revision: inactive.draftRevision,
      expectedPublication: inactive.state,
    }),
  ).rejects.toMatchObject({ shape: { code: 'conflict' } });
  expect((await h.op('automations.get', { id })).status).toBe('inactive');
  expect(await h.op('automations.versions', { id })).toHaveLength(1);
});
