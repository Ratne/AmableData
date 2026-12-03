import {
  automationGraphSchema,
  GOAL_TRIGGER_TYPES,
  STEP_TYPES,
  type GoalTrigger,
  type Step,
} from '@amable/api-types';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { expect, it } from 'vitest';
import { validateGraph } from '../../src/automation/validate';
import {
  automationExample,
  automationOverview,
  automationRecipes,
  automationStepReference,
  automationSteps,
  automationTopicReference,
  automationTopics,
  automationTriggerReference,
  automationTriggers,
  automationValidationCodes,
} from '../../src/mcp/reference/automations';
import { edge, goal, graph, seq } from '../automation/helpers';

const bytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).byteLength;
const context = {
  lookup: (id: string) => (id === 'next-automation' ? { graph: automationExample } : null),
  apps: { 'example-app': { echo: { type: 'object' as const, properties: {} } } },
  esignTemplates: { 'consent-template': { parties: ['contact'], sendable: true } },
};

function assertValid(input: unknown, settings = {}) {
  const parsed = automationGraphSchema.parse(input);
  const result = validateGraph(parsed, settings, context);
  expect(result.valid).toBe(true);
  expect(result.issues).toEqual([]);
}

it('covers every trigger and step with examples accepted by the graph schema and validator', () => {
  expect(Object.keys(automationTriggers)).toEqual([...GOAL_TRIGGER_TYPES]);
  expect(Object.keys(automationSteps)).toEqual([...STEP_TYPES]);
  for (const type of GOAL_TRIGGER_TYPES) {
    const ref = automationTriggerReference(type);
    expect(ref.fields).toMatchObject({ properties: { type: { const: type } } });
    expect(ref.events.length).toBeGreaterThan(0);
    expect(bytes(ref)).toBeLessThanOrEqual(12_000);
    assertValid(
      graph(
        [goal('g', [ref.example as GoalTrigger]), seq('s', [automationSteps.end.example])],
        [edge('g', 's')],
      ),
    );
  }
  for (const type of STEP_TYPES) {
    const ref = automationStepReference(type);
    expect(ref.fields).toMatchObject({
      required: expect.arrayContaining(['id', 'type']),
      properties: { type: { const: type } },
    });
    expect(ref.effect).toBeTypeOf('string');
    expect(bytes(ref)).toBeLessThanOrEqual(12_000);
    assertValid(
      graph(
        [goal('g', [{ type: 'api', call_name: 'fixture' }]), seq('s', [ref.example as Step])],
        [edge('g', 's')],
      ),
    );
  }
});

it('keeps reference topics within budget and validates all five recipes', () => {
  expect(bytes(automationOverview())).toBeLessThanOrEqual(8_000);
  expect(automationRecipes).toHaveLength(5);
  for (const topic of automationTopics)
    expect(bytes(automationTopicReference(topic))).toBeLessThanOrEqual(12_000);
  assertValid(automationExample);
  for (const { graph: recipe, settings } of automationRecipes) assertValid(recipe, settings);
});

it('documents every validation code, including app action input codes', () => {
  const sources = ['validate.ts', 'crm-validation.ts', 'references.ts'].map((name) =>
    readFileSync(new URL('../../src/automation/' + name, import.meta.url), 'utf8'),
  );
  const literalCodes = sources.flatMap((source) =>
    [
      ...source.matchAll(/add\(\s*'(?:error|warning)',\s*'([^']+)'/g),
      ...source.matchAll(/code:\s*'(invalid_filter|unknown_reference)'/g),
    ].map((match) => match[1]),
  );
  const appInput = readFileSync(
    new URL('../../../../packages/core/src/apps/input.ts', import.meta.url),
    'utf8',
  );
  const dynamicCodes = [...appInput.matchAll(/issues\.push\(\{\s*key,\s*code:\s*'([^']+)'/g)].map(
    (match) => 'app_input_' + match[1],
  );
  expect([...new Set([...literalCodes, ...dynamicCodes])].sort()).toEqual(
    Object.keys(automationValidationCodes).sort(),
  );
});
