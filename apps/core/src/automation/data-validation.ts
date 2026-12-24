import {
  type AutomationCondition,
  type AutomationGraph,
  type AutomationOutputField,
  type AutomationValueSource,
  type Step,
  type ValidationIssue,
  type GraphNode,
  isAutomationJson,
  safeAutomationKey,
} from '@amable/api-types';
import type { CompiledGraph } from './graph';
import { stepSources } from './execution-data';

export function stepOutputFields(step: Step): AutomationOutputField[] {
  return step.type === 'javascript'
    ? step.outputs
    : step.type === 'http_request' && step.capture
      ? (step.outputs ?? [])
      : [];
}
type OutputRef = Extract<AutomationValueSource, { type: 'output' }>;
type OutputTest = Extract<AutomationCondition, { type: 'output' }>;
function conditions(c: AutomationCondition): OutputTest[] {
  return c.type === 'group' ? c.conditions.flatMap(conditions) : c.type === 'output' ? [c] : [];
}

/** True if the expression can only match when this particular output exists. */
function provesPresent(c: AutomationCondition, ref: OutputRef | OutputTest): boolean {
  if (c.type === 'group')
    return c.op === 'and'
      ? c.conditions.some((child) => provesPresent(child, ref))
      : c.conditions.every((child) => provesPresent(child, ref));
  return (
    c.type === 'output' &&
    c.operator === 'is_not_empty' &&
    c.step_id === ref.step_id &&
    JSON.stringify(c.path) === JSON.stringify(ref.path)
  );
}

function validComparison(field: AutomationOutputField, test: OutputTest): boolean {
  const { operator, value } = test;
  if (operator === 'is_empty' || operator === 'is_not_empty') return value === undefined;
  const scalar = (v: unknown) =>
    field.type === 'date'
      ? typeof v === 'string' && Number.isFinite(Date.parse(v))
      : typeof v ===
          ({ text: 'string', number: 'number', boolean: 'boolean' } as Record<string, string>)[
            field.type
          ] ||
        (v === null && field.type === 'null');
  if (operator === 'in' || operator === 'not_in')
    return Array.isArray(value) && value.every(scalar);
  if (operator === 'between')
    return (
      (field.type === 'date' || field.type === 'number') &&
      Array.isArray(value) &&
      value.length === 2 &&
      value.every(scalar)
    );
  if (['gt', 'gte', 'lt', 'lte'].includes(operator))
    return (field.type === 'date' || field.type === 'number') && scalar(value);
  if (['starts_with', 'ends_with'].includes(operator))
    return field.type === 'text' && typeof value === 'string';
  if (operator === 'contains' || operator === 'not_contains')
    return field.type === 'list'
      ? value !== null && value !== undefined && !Array.isArray(value)
      : field.type === 'text' && typeof value === 'string';
  return scalar(value);
}

/** Check possible and guaranteed predecessors. A goal always starts a new position, with no inherited output. */
export function validateDataReferences(
  graph: AutomationGraph,
  compiled: CompiledGraph,
): ValidationIssue[] {
  const producers = new Map<string, { step: Step; node: string; index: number }>();
  const issues: ValidationIssue[] = [];
  const issue = (code: string, message: string, path: string, node_id: string) =>
    issues.push({ severity: 'error', code, message, path, node_id });
  graph.nodes.forEach((node) => {
    if (node.type === 'sequence')
      node.steps.forEach((step, index) => producers.set(step.id, { step, node: node.id, index }));
  });
  type Reach = 'all' | 'some' | 'none';
  const cache = new Map<string, Reach>();
  const reaches = (producer: string, node: string): Reach => {
    const key = producer + ':' + node,
      known = cache.get(key);
    if (known !== undefined) return known;
    cache.set(key, 'none'); // Cycles without a goal are reported by the graph validator.
    const parents = compiled.incoming.get(node) ?? [];
    const values = parents.map((edge) =>
      edge.source === producer
        ? 'all'
        : compiled.nodes.get(edge.source)?.type === 'goal'
          ? 'none'
          : reaches(producer, edge.source),
    );
    const r =
      values.length && values.every((v) => v === 'all')
        ? 'all'
        : values.every((v) => v === 'none')
          ? 'none'
          : 'some';
    cache.set(key, r);
    return r;
  };
  const guardedOnEntry = (ref: OutputRef | OutputTest, start: string): boolean => {
    const checked = new Map<string, boolean>();
    const visit = (id: string): boolean => {
      if (checked.has(id)) return checked.get(id)!;
      checked.set(id, false);
      const incoming = compiled.incoming.get(id) ?? [];
      const proved =
        incoming.length > 0 &&
        incoming.every((edge) => {
          const parent = compiled.nodes.get(edge.source);
          if (!parent || parent.type === 'goal') return false;
          const condition =
            parent.type === 'decision' &&
            parent.branches.find((b) => b.id === edge.source_handle)?.when;
          return (!!condition && provesPresent(condition, ref)) || visit(parent.id);
        });
      checked.set(id, proved);
      return proved;
    };
    return visit(start);
  };
  const check = (
    ref: OutputRef | OutputTest,
    node: GraphNode,
    idx: number,
    path: string,
    localGuard = false,
  ) => {
    const p = producers.get(ref.step_id);
    const field =
      p &&
      stepOutputFields(p.step).find((f) => JSON.stringify(f.path) === JSON.stringify(ref.path));
    if (!p || !field) {
      issue('unknown_output', 'The referenced output is not declared.', path, node.id);
      return;
    }
    const r = p.node === node.id ? (p.index < idx ? 'all' : 'none') : reaches(p.node, node.id);
    const guarded =
      ref.type === 'output' &&
      ('operator' in ref
        ? ref.operator === 'is_empty' || ref.operator === 'is_not_empty'
        : Object.hasOwn(ref, 'fallback'));
    const resetBeforeConsumer = p.node !== node.id && compiled.upstreamOf(node.id).has(p.node);
    if (
      (r === 'none' && !(resetBeforeConsumer && guarded)) ||
      ((r === 'some' || p.step.continue_on_error || field.optional) &&
        !guarded &&
        !localGuard &&
        !guardedOnEntry(ref, node.id))
    )
      issue(
        'output_unavailable',
        'This path does not guarantee the output. Use a prior step or an explicit fallback.',
        path,
        node.id,
      );
    if ('operator' in ref && !validComparison(field, ref))
      issue(
        'output_comparison',
        'The operator or comparison value does not match the output type.',
        path,
        node.id,
      );
  };
  graph.nodes.forEach((node, i) => {
    if (node.type === 'sequence')
      node.steps.forEach((step, j) => {
        const base = `nodes[${i}].steps[${j}]`;
        if (
          (step.type === 'javascript' || (step.type === 'http_request' && step.capture)) &&
          !safeAutomationKey(step.id)
        )
          issue(
            'invalid_output_id',
            'Choose another ID for this producing step.',
            base + '.id',
            node.id,
          );
        if (step.type === 'javascript' || step.type === 'http_request') {
          const keys = stepOutputFields(step).map((f) => JSON.stringify(f.path));
          if (new Set(keys).size !== keys.length)
            issue(
              'duplicate_output',
              'A path may only be declared once.',
              base + '.outputs',
              node.id,
            );
          if (step.type === 'http_request' && !step.capture && step.outputs?.length)
            issue(
              'output_capture_required',
              'Select a response format for HTTP outputs.',
              base + '.capture',
              node.id,
            );
        }
        for (const src of stepSources(step)) {
          if (src.type === 'output') check(src, node, j, base + '.inputs');
          if (src.type === 'literal' && !isAutomationJson(src.value))
            issue('invalid_input', 'Invalid input data.', base + '.inputs', node.id);
        }
      });
    if (node.type === 'decision')
      node.branches.forEach((b, j) => {
        if (!b.when) return;
        const at = `nodes[${i}].branches[${j}]`;
        if (b.filter.conditions.length > 0)
          issue(
            'ambiguous_filter',
            'Use contact filter leaves in the mixed condition.',
            at,
            node.id,
          );
        for (const ref of conditions(b.when))
          check(ref, node, 0, at + '.when', provesPresent(b.when, ref));
      });
  });
  return issues;
}
