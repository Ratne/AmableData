import {
  automationGraphSchema,
  type AutomationGraph,
  type DecisionNode,
  type StepOf,
} from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  availableOutputs,
  inferOutputFields,
} from '../../src/features/automations/lib/output-fields';
import {
  branchSize,
  branchesToUi,
  uiToBranches,
} from '../../src/features/automations/lib/branch-filter';
import { defaultStep, duplicateNode } from '../../src/features/automations/lib/defaults';

const pos = { x: 0, y: 0 };
const script = (id: string): StepOf<'javascript'> => ({
  id,
  type: 'javascript',
  inputs: {},
  code: 'return { value: 7 };',
  outputs: [{ path: ['value'], type: 'number' }],
});
const graph: AutomationGraph = {
  schema_version: 1,
  nodes: [
    { id: 'goal', type: 'goal', position: pos, triggers: [{ type: 'contact_created' }] },
    { id: 'entry', type: 'sequence', position: pos, steps: [script('always')] },
    { id: 'side', type: 'sequence', position: pos, steps: [script('sometimes')] },
    {
      id: 'join',
      type: 'sequence',
      position: pos,
      steps: [script('before'), script('current'), script('after')],
    },
    { id: 'reset', type: 'goal', position: pos, triggers: [{ type: 'contact_created' }] },
    { id: 'newposition', type: 'sequence', position: pos, steps: [] },
  ],
  edges: [
    ['goal', 'entry'],
    ['entry', 'side'],
    ['entry', 'join'],
    ['side', 'join'],
    ['join', 'reset'],
    ['reset', 'newposition'],
  ].map(([source, target], i) => ({ id: 'edge' + i, source: source!, target: target! })),
};

describe('JavaScript nel builder', () => {
  it('offre i produttori precedenti e distingue quelli disponibili solo su alcuni rami', () => {
    expect(availableOutputs(graph, 'join', 'current').map((o) => [o.stepId, o.partial])).toEqual([
      ['always', false],
      ['sometimes', true],
      ['before', false],
    ]);
    expect(availableOutputs(graph, 'newposition')).toEqual([]);
  });
  it('riconosce una radice JSON scalare, liste e chiavi letterali dei risultati', () => {
    expect(inferOutputFields(7)).toEqual([{ path: [], type: 'number' }]);
    expect(inferOutputFields({ 'a.b': { items: [1] }, ok: true })).toEqual([
      { path: [], type: 'object' },
      { path: ['a.b'], type: 'object' },
      { path: ['a.b', 'items'], type: 'list' },
      { path: ['ok'], type: 'boolean' },
    ]);
    expect(
      inferOutputFields(Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['k' + i, i]))),
    ).toHaveLength(128);
  });
  it('conserva i filtri misti e il conteggio anche rinominando il ramo', () => {
    const branches: DecisionNode['branches'] = [
      {
        id: 'rule',
        filter: { type: 'group', op: 'and', conditions: [] },
        when: {
          type: 'group',
          op: 'or',
          conditions: [
            { type: 'output', step_id: 'before', path: ['value'], operator: 'gt', value: 55 },
            {
              type: 'contact',
              filter: {
                type: 'group',
                op: 'and',
                conditions: [
                  { type: 'field', field: 'given_name', operator: 'equals', value: 'Ada' },
                ],
              },
            },
          ],
        },
      },
    ];
    const renamed = uiToBranches(
      branchesToUi(branches).map((b) => ({ ...b, label: 'Ordini' })),
      new Map(),
    );
    expect(renamed).toEqual([{ ...branches[0], label: 'Ordini' }]);
    expect(branchSize(renamed[0]!)).toBe(2);
  });
  it('duplica i riferimenti locali e conserva quelli diretti a un’altra sequenza', () => {
    const node = graph.nodes[3]!;
    if (node.type !== 'sequence') throw new Error('test graph');
    const copy = duplicateNode(
      {
        ...node,
        steps: [
          script('first'),
          {
            ...script('second'),
            inputs: {
              inside: { type: 'output', step_id: 'first', path: ['value'] },
              outside: { type: 'output', step_id: 'always', path: ['value'] },
            },
          },
        ],
      },
      new Set(['first', 'second']),
    );
    if (copy.type !== 'sequence' || copy.steps[1]?.type !== 'javascript')
      throw new Error('unexpected copy');
    expect(copy.steps[1].inputs).toEqual({
      inside: { type: 'output', step_id: copy.steps[0]!.id, path: ['value'] },
      outside: { type: 'output', step_id: 'always', path: ['value'] },
    });
    const template = defaultStep('javascript', 'newjs');
    expect(
      automationGraphSchema.safeParse({
        ...graph,
        nodes: [{ ...node, steps: [template] }],
        edges: [],
      }).success,
    ).toBe(true);
  });
});
