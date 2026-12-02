import { STEP_TYPES, automationGraphSchema } from '@amable/api-types';
import { expect, it } from 'vitest';
import { validateGraph } from '../../src/automation/validate';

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
    { type: 'move_opportunity_stage', pipeline_id: 'pipeline', stage_id: 'stage' },
    { type: 'create_order', items: [{ product_id: 'product', quantity: 1 }] },
    { type: 'cancel_subscription' },
    { type: 'http_request', method: 'GET', url: 'https://example.test/fixture' },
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
    create_order: 'irreversible',
    cancel_subscription: 'money',
    http_request: 'admin',
    app_action: 'admin',
    send_signature_request: 'outbound',
  });
});
