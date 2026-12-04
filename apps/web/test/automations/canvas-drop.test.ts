import { describe, expect, it } from 'vitest';
import { createNode } from '../../src/features/automations/lib/defaults';
import { flowToGraph, graphToFlow } from '../../src/features/automations/lib/flow-mapping';
import {
  insertableSequenceEdges,
  insertSequenceOnEdge,
} from '../../src/features/automations/lib/insert-sequence';

const position = { x: 0, y: 0 };
const decision = createNode({ kind: 'decision' }, position, new Set());
const target = createNode({ kind: 'sequence' }, position, new Set());
const goal = createNode({ kind: 'goal', trigger: 'contact_created' }, position, new Set());
const note = createNode({ kind: 'note' }, position, new Set());
const { nodes, edges } = graphToFlow({
  schema_version: 1,
  nodes: [decision, target, goal, note],
  edges: [
    { id: 'existing', source: decision.id, target: target.id, source_handle: 'default' },
    { id: 'wait', source: target.id, target: goal.id },
    { id: 'starts', source: goal.id, target: target.id },
    { id: 'note', source: target.id, target: note.id },
  ],
});
const inserted = graphToFlow({
  schema_version: 1,
  nodes: [createNode({ kind: 'sequence' }, position, new Set(nodes.map((node) => node.id)))],
  edges: [],
}).nodes[0]!;

describe('insert a sequence on the canvas', () => {
  it('rewires only the chosen edge and preserves the decision branch when persisted', () => {
    const split = insertSequenceOnEdge(nodes, edges, 'existing', inserted);
    expect(split).not.toBeNull();
    const graph = flowToGraph([...nodes, inserted], split!);
    expect(graph.edges).toEqual([
      { id: 'existing', source: decision.id, target: inserted.id, source_handle: 'default' },
      expect.objectContaining({ source: inserted.id, target: target.id }),
      { id: 'wait', source: target.id, target: goal.id },
      { id: 'starts', source: goal.id, target: target.id },
    ]);
    expect(new Set(graph.edges.map(({ id }) => id)).size).toBe(4);
    expect(edges[0]?.target).toBe(target.id);
  });

  it('allows transitions out of an Objective and protects incoming waits', () => {
    expect(insertableSequenceEdges(nodes, edges)).toEqual(new Set(['existing', 'starts']));
    expect(insertSequenceOnEdge(nodes, edges, 'wait', inserted)).toBeNull();
    expect(insertSequenceOnEdge(nodes, edges, 'note', inserted)).toBeNull();
    expect(insertSequenceOnEdge(nodes, edges, 'removed', inserted)).toBeNull();
    expect(insertSequenceOnEdge(nodes, edges, 'existing', nodes[1]!)).toBeNull();
  });

  it('keeps graph limits and cannot insert a different type', () => {
    expect(
      insertableSequenceEdges(
        Array.from({ length: 500 }, () => nodes[0]!),
        edges,
      ).size,
    ).toBe(0);
    expect(
      insertableSequenceEdges(
        nodes,
        Array.from({ length: 2_000 }, () => edges[0]!),
      ).size,
    ).toBe(0);
    expect(insertSequenceOnEdge(nodes.slice(0, -1), edges, 'existing', nodes[3]!)).toBeNull();
  });
});
