import type { AutomationGraph, AutomationJson, AutomationOutputField } from '@amable/api-types';

export type OutputChoice = AutomationOutputField & {
  stepId: string;
  label: string;
  partial: boolean;
};

export function availableOutputs(
  graph: AutomationGraph,
  nodeId: string,
  beforeStep?: string | null,
): OutputChoice[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const parents = new Map<string, string[]>();
  for (const edge of graph.edges)
    parents.set(edge.target, [...(parents.get(edge.target) ?? []), edge.source]);
  const current = byId.get(nodeId);
  if (!current) return [];
  const cache = new Map<string, Map<string, boolean>>();
  // A goal opens a new execution position. At a join, mark producers absent from at least one path.
  function previous(id: string, stack: Set<string>): Map<string, boolean> {
    const known = cache.get(id);
    if (known) return known;
    if (stack.has(id) || byId.get(id)?.type === 'goal') return new Map();
    const next = new Set(stack).add(id);
    const paths = (parents.get(id) ?? []).map((parent) => {
      const inherited = new Map(previous(parent, next));
      if (byId.get(parent)?.type === 'sequence') inherited.set(parent, true);
      return inherited;
    });
    const result = new Map<string, boolean>();
    for (const path of paths)
      for (const producer of path.keys())
        result.set(
          producer,
          paths.every((p) => p.get(producer) === true),
        );
    cache.set(id, result);
    return result;
  }
  const producers = previous(nodeId, new Set());
  const choices: OutputChoice[] = [];
  for (const node of graph.nodes) {
    if (node.type !== 'sequence' || (node.id !== nodeId && !producers.has(node.id))) continue;
    for (const step of node.steps) {
      if (node.id === nodeId && step.id === beforeStep) break;
      const outputs =
        step.type === 'javascript'
          ? step.outputs
          : step.type === 'http_request' && step.capture
            ? (step.outputs ?? [])
            : [];
      for (const field of outputs)
        choices.push({
          ...field,
          stepId: step.id,
          partial: !!field.optional || (node.id !== nodeId && !producers.get(node.id)),
          label: `${node.label || node.id} · ${step.id} · ${JSON.stringify(field.path)}`,
        });
    }
  }
  return choices;
}

export function inferOutputFields(value: AutomationJson): AutomationOutputField[] {
  const fields: AutomationOutputField[] = [];
  function visit(item: AutomationJson, path: string[]): void {
    if (fields.length >= 128 || path.length > 12) return;
    const type: AutomationOutputField['type'] =
      item === null
        ? 'null'
        : Array.isArray(item)
          ? 'list'
          : typeof item === 'object'
            ? 'object'
            : typeof item === 'string'
              ? 'text'
              : typeof item === 'number'
                ? 'number'
                : 'boolean';
    fields.push({ path, type });
    if (type === 'object' && item !== null && typeof item === 'object')
      for (const [key, child] of Object.entries(item)) visit(child, [...path, key]);
  }
  visit(value, []);
  return fields;
}

export const outputId = (stepId: string, path: readonly string[]) =>
  JSON.stringify([stepId, ...path]);
