// @vitest-environment jsdom
import type { AutomationGraph } from '@amable/api-types';
import { act, createElement, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { flowToGraph, graphToFlow } from '../../src/features/automations/lib/flow-mapping';
import { useGraphHistory } from '../../src/features/automations/pages/automation-editor/use-graph-history';

it('undoes a pending edit immediately and preserves it for redo', () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial: AutomationGraph = {
    schema_version: 1,
    nodes: [{ id: 'sequence', type: 'sequence', position: { x: 0, y: 0 }, steps: [] }],
    edges: [],
  };
  const root = createRoot(document.createElement('div'));
  let editor!: {
    label: string | undefined;
    rename: (name: string) => void;
    undo: () => void;
    redo: () => void;
  };

  function Probe() {
    const [nodes, setNodes] = useState(() => graphToFlow(initial).nodes);
    const [edges, setEdges] = useState(() => graphToFlow(initial).edges);
    const dragging = useRef(false);
    const graph = flowToGraph(nodes, edges);
    const { undo, redo } = useGraphHistory({
      graphJson: JSON.stringify(graph),
      setNodes,
      setEdges,
      dragging,
    });
    const node = graph.nodes[0];
    if (node?.type !== 'sequence') throw new Error('Expected the sequence fixture');
    editor = {
      label: node.label,
      rename: (label) => setNodes(graphToFlow({ ...graph, nodes: [{ ...node, label }] }).nodes),
      undo,
      redo,
    };
    return null;
  }

  try {
    act(() => root.render(createElement(Probe)));
    act(() => editor.rename('Pre-lancio'));
    act(() => {
      vi.advanceTimersByTime(350);
    });
    act(() => editor.rename('Pre-lancio con CTA'));
    act(() => editor.undo());
    expect(editor.label).toBe('Pre-lancio');
    act(() => editor.redo());
    expect(editor.label).toBe('Pre-lancio con CTA');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
