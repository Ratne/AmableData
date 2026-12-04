import type { GraphNode } from '@amable/api-types';
import {
  DEFAULT_HANDLE,
  takenIds,
  type AutomationFlowEdge,
  type AutomationFlowNode,
} from './flow-mapping';
import { uniqueId } from './ids';

function hasCapacity(nodes: readonly AutomationFlowNode[], edges: readonly AutomationFlowEdge[]) {
  // Splitting adds one node and one net edge, within the graph schema limits.
  return nodes.length < 500 && edges.length < 2_000;
}

function isInsertable(edge: AutomationFlowEdge, getNode: (id: string) => GraphNode | undefined) {
  if (edge.source === edge.target) return false;
  const source = getNode(edge.source);
  const target = getNode(edge.target);
  // Edges into goals suspend execution; splitting one would move the wait.
  if (target?.type !== 'sequence' && target?.type !== 'decision') return false;
  if (source === undefined || source.type === 'note') return false;
  const handle = edge.sourceHandle ?? DEFAULT_HANDLE;
  return (
    source.type !== 'decision' ||
    handle === DEFAULT_HANDLE ||
    source.branches.some(({ id }) => id === handle)
  );
}

/** Compute affordances for the whole graph in a single pass. */
export function insertableSequenceEdges(
  nodes: readonly AutomationFlowNode[],
  edges: readonly AutomationFlowEdge[],
): ReadonlySet<string> {
  if (!hasCapacity(nodes, edges)) return new Set();
  const byId = new Map(nodes.map(({ id, data }) => [id, data.node]));
  const insertable = new Set<string>();
  const getNode = (id: string) => byId.get(id);
  for (const edge of edges) {
    if (isInsertable(edge, getNode)) insertable.add(edge.id);
  }
  return insertable;
}

/** Callers add the empty sequence and replace the edges in the same graph edit. */
export function insertSequenceOnEdge(
  nodes: readonly AutomationFlowNode[],
  edges: readonly AutomationFlowEdge[],
  edgeId: string,
  sequence: AutomationFlowNode,
): AutomationFlowEdge[] | null {
  if (
    !hasCapacity(nodes, edges) ||
    sequence.data.node.type !== 'sequence' ||
    sequence.data.node.steps.length !== 0
  ) {
    return null;
  }
  const edge = edges.find(({ id }) => id === edgeId);
  if (!edge || !isInsertable(edge, (id) => nodes.find((node) => node.id === id)?.data.node)) {
    return null;
  }
  const taken = takenIds(nodes.map(({ data }) => data.node));
  if (taken.has(sequence.id)) return null;
  taken.add(sequence.id);
  for (const { id } of edges) taken.add(id);
  const nextId = uniqueId('e', taken);
  return edges.flatMap((current) =>
    current.id === edgeId
      ? [
          { ...edge, target: sequence.id, targetHandle: null, selected: false },
          {
            ...edge,
            id: nextId,
            source: sequence.id,
            sourceHandle: null,
            selected: false,
          },
        ]
      : [current],
  );
}
