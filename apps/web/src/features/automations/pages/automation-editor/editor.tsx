import type { AutomationDetail, GraphNode, NodeStats, ValidationResult } from '@amable/api-types';
import { DashboardConfirmDialog, toast, useTheme } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  applyNodeChanges,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Connection,
  type NodeChange,
  type OnSelectionChangeParams,
  type Viewport,
} from '@xyflow/react';
import {
  ArrowLeft,
  BarChart3,
  History,
  Keyboard,
  LayoutGrid,
  Loader2,
  Pause,
  Play,
  Redo2,
  Settings2,
  ShieldCheck,
  Undo2,
  UserPlus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../../i18n';
import { EditLockBanner } from '../../../../lib/edit-lock/edit-lock-banner';
import { editLockPath, useEditLock } from '../../../../lib/edit-lock/use-edit-lock';
import { CrmApiError } from '../../../crm/api/client';
import { errorMessage } from '../../../crm/api/hooks';
import { automationKeys, useAutomationApi, useAutomationPermissions } from '../../api/hooks';
import { CanvasContext, statsKey, type CanvasContextValue } from '../../components/canvas-context';
import { CanvasDragProvider, canvasEdgeTypes } from '../../components/canvas-drag';
import { nodeTypes } from '../../components/canvas-nodes';
import { DecisionPanel } from '../../components/decision-panel';
import { availableOutputs } from '../../lib/output-fields';
import {
  ConflictDialog,
  EnrollDialog,
  SettingsDialog,
  ShortcutsDialog,
  VersionsDialog,
} from '../../components/dialogs';
import { EnrollmentsPanel } from '../../components/enrollments-panel';
import { GoalPanel } from '../../components/goal-panel';
import { IssueList } from '../../components/issue-list';
import { Palette } from '../../components/palette';
import { SequencePanel } from '../../components/sequence-panel';
import { createNode, duplicateNode, type PaletteItem } from '../../lib/defaults';
import {
  canConnect,
  connectionToEdge,
  flowToGraph,
  graphToFlow,
  takenIds,
  type AutomationFlowEdge,
  type AutomationFlowNode,
} from '../../lib/flow-mapping';
import { groupIssues, localIssues, serverIssues, type CanvasIssue } from '../../lib/issues';
import { insertableSequenceEdges, insertSequenceOnEdge } from '../../lib/insert-sequence';
import { tidyLayout } from '../../lib/layout';
import { NoteColorPicker } from './note-color-picker';
import { SaveIndicator, ToolButton } from './toolbar';
import { useDraftAutosave, useFlushOnLeave } from './use-draft-autosave';
import { useEditorShortcuts } from './use-editor-shortcuts';
import { useGraphHistory } from './use-graph-history';
import { usePublishActions } from './use-publish-actions';

function nodeTitle(node: GraphNode | undefined, t: ReturnType<typeof useI18n>['t']): string {
  if (node === undefined) return '';
  if (node.type === 'note') return t('auto.node.note');
  return node.label ?? t(`auto.node.${node.type}`);
}

export function Editor({ detail }: { detail: AutomationDetail }) {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const { slug, api } = useAutomationApi();
  const perms = useAutomationPermissions();
  const queryClient = useQueryClient();
  const automationId = detail.id;
  const reloadRef = useRef<() => void>(() => undefined);
  const lock = useEditLock(
    perms.canWrite ? editLockPath(slug, 'automations', automationId) : null,
    {
      onLost: (holder) =>
        toast.warning(
          holder
            ? t('common.lock.takenOver', { name: holder.user_name })
            : t('common.lock.takenOverSomeone'),
        ),
      onStale: () => reloadRef.current(),
    },
  );
  const readOnly = !perms.canWrite || !lock.canEdit;
  const flow = useReactFlow<AutomationFlowNode, AutomationFlowEdge>();
  const wrapper = useRef<HTMLDivElement>(null);
  // The draft and the published version can have different layouts: each keeps its own view.
  const viewports = useRef<{ draft?: Viewport; report?: Viewport }>({});
  const refocusSequence = useRef<string | null>(null);
  const sequenceHeading = useRef<HTMLSpanElement>(null);
  const nodesInitialized = useNodesInitialized();

  const initial = useMemo(() => graphToFlow(detail.draft_graph), [detail.draft_graph]);
  const [nodes, setNodes, onNodesChange] = useNodesState<AutomationFlowNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<AutomationFlowEdge>(initial.edges);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [sequenceId, setSequenceId] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const canvasReadOnly = readOnly || reporting;
  const view = reporting ? 'report' : 'draft';
  const [drillNode, setDrillNode] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [dialog, setDialog] = useState<
    'settings' | 'versions' | 'enroll' | 'shortcuts' | 'unpublish' | null
  >(null);
  const [resolving, setResolving] = useState(false);
  const dragging = useRef(false);

  const graph = useMemo(() => flowToGraph(nodes, edges), [nodes, edges]);
  const graphJson = useMemo(() => JSON.stringify(graph), [graph]);
  const { sync, snapshot } = useDraftAutosave(detail, graphJson, readOnly);

  // Publish validation of every saved revision: inline issues on the nodes.
  const liveValidation = useQuery({
    queryKey: [...automationKeys.detail(slug, automationId), 'validate', snapshot.revision],
    queryFn: () => api.validate(automationId),
    enabled: perms.canRead,
    staleTime: Infinity,
  });
  const currentValidation = validation ?? liveValidation.data ?? null;
  useEffect(() => setValidation(null), [snapshot.revision]);

  const issues: CanvasIssue[] = useMemo(() => {
    const local = localIssues(graph);
    const server =
      snapshot.status === 'saved' && currentValidation
        ? serverIssues(graph, currentValidation.issues)
        : [];
    return [...local, ...server];
  }, [graph, currentValidation, snapshot.status]);
  const issuesByNode = useMemo(() => groupIssues(issues), [issues]);

  const { applyGraph, record, undo, redo, canUndo, canRedo } = useGraphHistory({
    graphJson,
    dragging,
    setNodes,
    setEdges,
  });

  // ---------------------------------------------------------------- edits
  const updateNode = useCallback(
    (node: GraphNode) => {
      if (canvasReadOnly) return;
      setNodes((current) => current.map((n) => (n.id === node.id ? { ...n, data: { node } } : n)));
    },
    [canvasReadOnly, setNodes],
  );
  const updateSequence = useCallback(
    (node: GraphNode, structural = false) => {
      if (canvasReadOnly) return;
      if (structural) {
        record(
          graphJson,
          JSON.stringify({
            ...graph,
            nodes: graph.nodes.map((n) => (n.id === node.id ? node : n)),
          }),
        );
      }
      updateNode(node);
    },
    [canvasReadOnly, graph, graphJson, record, updateNode],
  );

  const addCanvasNode = useCallback(
    (node: GraphNode, nextEdges: AutomationFlowEdge[]) => {
      const [added] = graphToFlow({ schema_version: 1, nodes: [node], edges: [] }).nodes;
      if (!added) return;
      const nextNodes = [
        ...nodes.map((current) => ({ ...current, selected: false })),
        { ...added, selected: true },
      ];
      record(graphJson, JSON.stringify(flowToGraph(nextNodes, nextEdges)));
      setNodes(nextNodes);
      setEdges(nextEdges);
      setSelectedId(node.id);
    },
    [graphJson, nodes, record, setEdges, setNodes],
  );

  const addNode = useCallback(
    (item: PaletteItem, at?: { x: number; y: number }) => {
      if (canvasReadOnly || sequenceId !== null || graph.nodes.length >= 500) return;
      let position = at;
      if (position === undefined) {
        // Next column to the right of the flow, level with the selected node.
        const flowNodes = graph.nodes.filter((n) => n.type !== 'note');
        const anchor =
          graph.nodes.find((n) => n.id === selectedId) ?? flowNodes[flowNodes.length - 1];
        if (anchor === undefined) {
          const box = wrapper.current?.getBoundingClientRect();
          const center = box
            ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
            : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
          const p = flow.screenToFlowPosition(center);
          position = { x: p.x - 120, y: p.y - 40 };
        } else {
          const right = Math.max(...flowNodes.map((n) => n.position.x), anchor.position.x);
          position =
            item.kind === 'note'
              ? { x: anchor.position.x, y: anchor.position.y + 220 }
              : { x: right + 320, y: anchor.position.y };
        }
        requestAnimationFrame(() => void flow.fitView({ padding: 0.2, duration: 200, maxZoom: 1 }));
      }
      const node = createNode(item, position, takenIds(graph.nodes));
      addCanvasNode(node, edges);
    },
    [addCanvasNode, canvasReadOnly, edges, flow, graph.nodes, selectedId, sequenceId],
  );

  const insertableEdges = useMemo(() => insertableSequenceEdges(nodes, edges), [nodes, edges]);
  const canInsertOnEdge = useCallback(
    (id: string) => !canvasReadOnly && insertableEdges.has(id),
    [canvasReadOnly, insertableEdges],
  );
  const insertOnEdge = useCallback(
    (id: string, at: { x: number; y: number }) => {
      if (!canInsertOnEdge(id)) return;
      const node = createNode({ kind: 'sequence' }, at, takenIds(graph.nodes));
      const [added] = graphToFlow({ schema_version: 1, nodes: [node], edges: [] }).nodes;
      const nextEdges = added && insertSequenceOnEdge(nodes, edges, id, added);
      if (nextEdges) addCanvasNode(node, nextEdges);
    },
    [addCanvasNode, canInsertOnEdge, edges, graph.nodes, nodes],
  );

  const duplicateSelected = useCallback(() => {
    if (canvasReadOnly || sequenceId !== null || selectedId === null || nodes.length >= 500) return;
    const source = graph.nodes.find((n) => n.id === selectedId);
    if (source === undefined) return;
    const copy = duplicateNode(source, takenIds(graph.nodes));
    addCanvasNode(copy, edges);
  }, [addCanvasNode, canvasReadOnly, edges, graph.nodes, nodes.length, selectedId, sequenceId]);

  const tidy = useCallback(() => {
    if (canvasReadOnly || sequenceId !== null) return;
    applyGraph(tidyLayout(graph), false);
    requestAnimationFrame(() => void flow.fitView({ padding: 0.2, duration: 300, maxZoom: 1 }));
  }, [applyGraph, canvasReadOnly, flow, graph, sequenceId]);

  const onConnect = useCallback(
    (connection: Connection) => {
      if (canvasReadOnly) return;
      setEdges((current) =>
        current.length < 2000 && canConnect(connection, nodes, current)
          ? [...current, connectionToEdge(connection, nodes, current)]
          : current,
      );
    },
    [canvasReadOnly, nodes, setEdges],
  );

  const onSelectionChange = useCallback(({ nodes: picked }: OnSelectionChangeParams) => {
    setSelectedId(picked.length === 1 ? (picked[0]?.id ?? null) : null);
  }, []);

  const openSequence = useCallback(
    (id: string) => {
      viewports.current[view] = flow.getViewport();
      if (!reporting) {
        setSelectedId(id);
        setNodes((current) => current.map((node) => ({ ...node, selected: node.id === id })));
      }
      setSelectedStepId(null);
      setDrillNode(null);
      setSequenceId(id);
    },
    [flow, reporting, setNodes, view],
  );
  const closeSequence = useCallback(() => {
    refocusSequence.current = sequenceId;
    setSequenceId(null);
    setSelectedStepId(null);
  }, [sequenceId]);

  useEffect(() => {
    if (sequenceId !== null) sequenceHeading.current?.focus();
    else if (nodesInitialized && refocusSequence.current !== null) {
      const id = refocusSequence.current;
      refocusSequence.current = null;
      wrapper.current
        ?.querySelector<HTMLButtonElement>(`[data-testid="open-sequence-${id}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [nodesInitialized, sequenceId]);

  // -------------------------------------------------------------- reporting
  const publishedId = detail.published_version?.id;
  const published = useQuery({
    queryKey: [...automationKeys.detail(slug, automationId), 'version', publishedId],
    queryFn: () => api.version(automationId, publishedId!),
    enabled: reporting && publishedId !== undefined,
    staleTime: Infinity,
  });
  const reportGraph = reporting && publishedId !== undefined ? published.data?.graph : undefined;
  const reportFlow = useMemo(() => (reportGraph ? graphToFlow(reportGraph) : null), [reportGraph]);
  // Sizes measured by the canvas (the mini map needs them), for this published graph only.
  const [measured, setMeasured] = useState<{
    flow: typeof reportFlow;
    nodes: AutomationFlowNode[];
  } | null>(null);
  const reportNodes = measured?.flow === reportFlow ? measured?.nodes : reportFlow?.nodes;
  const onReportNodesChange = useCallback(
    (changes: NodeChange<AutomationFlowNode>[]) =>
      setMeasured((current) => ({
        flow: reportFlow,
        nodes: applyNodeChanges(
          changes,
          current?.flow === reportFlow ? current.nodes : (reportFlow?.nodes ?? []),
        ),
      })),
    [reportFlow],
  );
  const stats = useQuery({
    queryKey: automationKeys.stats(slug, automationId),
    queryFn: () => api.stats(automationId),
    enabled: reporting,
    refetchInterval: reporting ? 10_000 : false,
  });
  const statsMap = useMemo(() => {
    if (!reporting) return null;
    const map = new Map<string, NodeStats>();
    for (const row of stats.data?.nodes ?? []) map.set(statsKey(row.node_id, row.step_id), row);
    return map;
  }, [reporting, stats.data]);
  const stepStats = useMemo(() => {
    if (!reporting) return undefined;
    return new Map(
      (stats.data?.nodes ?? [])
        .filter((row) => row.node_id === sequenceId && row.step_id !== null)
        .map((row) => [row.step_id!, row]),
    );
  }, [reporting, sequenceId, stats.data]);
  const reportPending = reporting && publishedId !== undefined && published.isPending;
  const reportError = reporting && publishedId !== undefined && published.isError;
  const viewNodes = (reportGraph ?? graph).nodes;
  const viewedSequence = viewNodes.find(
    (node) => node.id === sequenceId && node.type === 'sequence',
  );
  const draftHasSequence = graph.nodes.some(
    (node) => node.id === sequenceId && node.type === 'sequence',
  );
  useEffect(() => {
    if (sequenceId !== null && !reporting && !draftHasSequence) closeSequence();
  }, [closeSequence, draftHasSequence, reporting, sequenceId]);

  const canvas: CanvasContextValue = useMemo(
    () => ({
      readOnly: canvasReadOnly,
      stats: statsMap,
      issues: reporting ? new Map() : issuesByNode,
      updateNode,
      openCounters: (nodeId: string) => setDrillNode(nodeId),
      openSequence,
    }),
    [canvasReadOnly, issuesByNode, openSequence, reporting, statsMap, updateNode],
  );

  const { publishing, publish, unpublish, check } = usePublishActions(
    automationId,
    sync,
    setValidation,
  );

  // ------------------------------------------------------------ edit lock
  // Behind another editor, or right after getting the lock from them: adopt the server draft.
  reloadRef.current = () => {
    void sync
      .resolveWithServer()
      .then((server) => applyGraph(server.graph, false))
      .catch(() => undefined);
    void queryClient.invalidateQueries({
      queryKey: automationKeys.detail(slug, automationId),
      exact: true,
    });
  };

  useEffect(() => {
    if (
      snapshot.status === 'error' &&
      snapshot.error instanceof CrmApiError &&
      snapshot.error.status === 423
    ) {
      toast.warning(t('common.lock.lost'));
    }
  }, [snapshot.status, snapshot.error, t]);

  // ------------------------------------------------------------- keyboard
  const clearSelection = useCallback(() => {
    if (sequenceId !== null) {
      if (selectedStepId !== null) setSelectedStepId(null);
      else closeSequence();
      return;
    }
    setSelectedId(null);
    setDrillNode(null);
    setNodes((current) => current.map((n) => (n.selected ? { ...n, selected: false } : n)));
  }, [closeSequence, selectedStepId, sequenceId, setNodes]);
  const toggleReporting = useCallback(() => {
    // While the published version loads there is no canvas to remember.
    if (sequenceId === null && (!reporting || reportFlow !== null))
      viewports.current[view] = flow.getViewport();
    setDrillNode(null);
    setSelectedStepId(null);
    setReporting((v) => !v);
  }, [flow, reportFlow, reporting, sequenceId, view]);
  const fitView = useCallback(() => {
    if (sequenceId === null) void flow.fitView({ padding: 0.2, duration: 300 });
  }, [flow, sequenceId]);
  const showShortcuts = useCallback(() => setDialog('shortcuts'), []);
  useEditorShortcuts({
    sync,
    readOnly: canvasReadOnly,
    undo,
    redo,
    duplicateSelected,
    clearSelection,
    toggleReporting,
    fitView,
    tidy,
    showShortcuts,
    addNode,
  });
  useFlushOnLeave(sync);

  const selectedNode = viewNodes.find((n) => n.id === selectedId);
  const nodeIssues = (id: string) => issuesByNode.get(id)?.messages ?? [];
  const sequences = viewNodes
    .filter((n) => n.type === 'sequence')
    .map((n) => ({ id: n.id, label: n.label ?? n.id }));
  const taken = takenIds(graph.nodes);
  const labelOf = (id: string | null) =>
    id === null
      ? ''
      : nodeTitle(
          viewNodes.find((n) => n.id === id),
          t,
        ) || id;
  const graphLevel = issues.filter((issue) => issue.nodeId === null);
  const totals = {
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
  };

  const panel: { title: string; body: ReactNode } | null =
    reporting && drillNode !== null
      ? {
          title: t('auto.report.drill', { name: labelOf(drillNode) }),
          body: (
            <EnrollmentsPanel
              key={drillNode}
              automationId={automationId}
              nodeId={drillNode}
              nodeLabel={labelOf}
              canWrite={perms.canWrite}
            />
          ),
        }
      : !reporting && selectedNode !== undefined && selectedNode.type !== 'sequence'
        ? {
            title: nodeTitle(selectedNode, t),
            body:
              selectedNode.type === 'goal' ? (
                <GoalPanel
                  node={selectedNode}
                  onChange={updateNode}
                  disabled={readOnly}
                  slug={slug}
                  issues={nodeIssues(selectedNode.id)}
                />
              ) : selectedNode.type === 'decision' ? (
                <DecisionPanel
                  key={selectedNode.id}
                  node={selectedNode}
                  onChange={updateNode}
                  disabled={readOnly}
                  takenIds={taken}
                  outputs={availableOutputs(graph, selectedNode.id)}
                  issues={nodeIssues(selectedNode.id)}
                />
              ) : (
                <NoteColorPicker node={selectedNode} disabled={readOnly} onChange={updateNode} />
              ),
          }
        : null;

  return (
    <CanvasContext.Provider value={canvas}>
      <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="automation-editor">
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-3 py-1.5">
          <div className="flex w-full min-w-0 items-center gap-1 xl:w-auto xl:flex-1">
            {sequenceId !== null ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2"
                aria-label={t('auto.seq.back')}
                onClick={closeSequence}
              >
                <ArrowLeft className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button asChild variant="ghost" size="sm" className="h-8 px-2">
                <Link
                  to="/t/$tenant/automations"
                  params={{ tenant: slug }}
                  aria-label={t('auto.title')}
                >
                  <ArrowLeft className="size-4" aria-hidden />
                </Link>
              </Button>
            )}
            <div className="mx-1 flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate text-sm font-medium" data-testid="automation-title">
                {detail.name}
              </span>
              {sequenceId !== null ? (
                <>
                  <span aria-hidden className="text-muted-foreground">
                    /
                  </span>
                  <span
                    ref={sequenceHeading}
                    tabIndex={-1}
                    className="truncate text-sm font-medium"
                  >
                    {nodeTitle(viewedSequence, t) || t('auto.node.sequence')}
                  </span>
                </>
              ) : null}
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {t(`auto.status.${detail.status}`)}
              </span>
              {readOnly ? (
                <span className="text-xs text-muted-foreground">{t('auto.editor.readOnly')}</span>
              ) : reporting ? (
                detail.published_version ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('auto.report.version', { number: detail.published_version.number })}
                  </span>
                ) : null
              ) : (
                <SaveIndicator status={snapshot.status} />
              )}
            </div>
          </div>
          {!reporting && totals.errors + totals.warnings > 0 ? (
            <span className="mr-1 text-xs text-muted-foreground" data-testid="issue-totals">
              {t('auto.issues.count', { errors: totals.errors, warnings: totals.warnings })}
            </span>
          ) : null}
          {!canvasReadOnly ? (
            <>
              <ToolButton label={t('auto.editor.undo')} onClick={undo} disabled={!canUndo}>
                <Undo2 className="size-4" aria-hidden />
              </ToolButton>
              <ToolButton label={t('auto.editor.redo')} onClick={redo} disabled={!canRedo}>
                <Redo2 className="size-4" aria-hidden />
              </ToolButton>
              {sequenceId === null ? (
                <ToolButton label={t('auto.editor.tidy')} onClick={tidy} testId="tidy">
                  <LayoutGrid className="size-4" aria-hidden />
                </ToolButton>
              ) : null}
            </>
          ) : null}
          {!reporting ? (
            <ToolButton
              label={t('auto.editor.validate')}
              onClick={() => void check()}
              testId="validate"
            >
              <ShieldCheck className="size-4" aria-hidden />
            </ToolButton>
          ) : null}
          <ToolButton
            label={t('auto.editor.reporting')}
            active={reporting}
            onClick={toggleReporting}
            testId="toggle-reporting"
          >
            <BarChart3 className="size-4" aria-hidden />
            <span className="hidden text-xs xl:inline">{t('auto.editor.reporting')}</span>
          </ToolButton>
          <ToolButton label={t('auto.editor.versions')} onClick={() => setDialog('versions')}>
            <History className="size-4" aria-hidden />
          </ToolButton>
          <ToolButton label={t('auto.editor.settings')} onClick={() => setDialog('settings')}>
            <Settings2 className="size-4" aria-hidden />
          </ToolButton>
          {perms.canWrite && !reporting ? (
            <ToolButton
              label={t('auto.editor.enroll')}
              onClick={() => setDialog('enroll')}
              disabled={detail.status !== 'active'}
            >
              <UserPlus className="size-4" aria-hidden />
            </ToolButton>
          ) : null}
          <ToolButton label={t('auto.editor.shortcuts')} onClick={() => setDialog('shortcuts')}>
            <Keyboard className="size-4" aria-hidden />
          </ToolButton>
          {perms.canPublish && !reporting ? (
            <>
              {detail.status === 'active' ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-1 h-8"
                  onClick={() => setDialog('unpublish')}
                  disabled={readOnly}
                  data-testid="unpublish"
                >
                  <Pause className="size-3.5" aria-hidden /> {t('auto.editor.unpublish')}
                </Button>
              ) : null}
              <Button
                size="sm"
                className="ml-1 h-8"
                disabled={
                  readOnly ||
                  publishing ||
                  (detail.status === 'active' &&
                    !detail.has_unpublished_changes &&
                    snapshot.status === 'saved')
                }
                onClick={() => void publish()}
                data-testid="publish"
              >
                {publishing ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : (
                  <Play className="size-3.5" aria-hidden />
                )}
                {t('auto.editor.publish')}
              </Button>
            </>
          ) : null}
        </div>

        <EditLockBanner lock={lock} canTakeover={perms.canPublish} />

        {reporting && stats.data ? (
          <div
            className="shrink-0 border-b bg-muted/30 px-4 py-1.5 text-xs text-muted-foreground"
            data-testid="report-summary"
          >
            {t('auto.report.summary', {
              active: stats.data.enrollments.active,
              completed: stats.data.enrollments.completed,
              failed: stats.data.enrollments.failed,
            })}
            {sequenceId === null ? (
              <span className="ml-2 opacity-70">{t('auto.report.hint')}</span>
            ) : null}
          </div>
        ) : null}

        {reportPending || reportError || (reporting && publishedId === undefined) ? (
          <div className="p-4 text-sm text-muted-foreground" role="status">
            {reportPending
              ? t('auto.loading')
              : reportError
                ? errorMessage(t, published.error)
                : t('auto.report.noPublished')}
          </div>
        ) : sequenceId !== null ? (
          viewedSequence?.type === 'sequence' ? (
            <SequencePanel
              key={sequenceId}
              node={viewedSequence}
              onChange={updateSequence}
              disabled={canvasReadOnly}
              takenIds={taken}
              issues={reporting ? [] : nodeIssues(viewedSequence.id)}
              stepIssues={
                (reporting ? undefined : issuesByNode.get(viewedSequence.id)?.byStep) ?? new Map()
              }
              selectedStepId={selectedStepId}
              onSelectStep={setSelectedStepId}
              ctx={{
                slug,
                automationId,
                sequences,
                outputs: availableOutputs(reportGraph ?? graph, viewedSequence.id, selectedStepId),
                graph: reportGraph ?? graph,
                canPublish: perms.canPublish && !canvasReadOnly,
              }}
              {...(stepStats === undefined ? {} : { stats: stepStats })}
            />
          ) : (
            <div className="p-4 text-sm text-muted-foreground" role="status">
              {t('auto.report.sequenceUnavailable')}
            </div>
          )
        ) : (
          <CanvasDragProvider
            canvasRef={wrapper}
            disabled={canvasReadOnly || nodes.length >= 500}
            canInsertOnEdge={canInsertOnEdge}
            onInsertOnEdge={insertOnEdge}
            onDropNode={addNode}
          >
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              {!canvasReadOnly && nodes.length < 500 ? <Palette onAdd={addNode} /> : null}
              <div ref={wrapper} className="relative min-w-0 flex-1">
                <ReactFlow<AutomationFlowNode, AutomationFlowEdge>
                  key={view}
                  nodes={reportNodes ?? nodes}
                  edges={reportFlow?.edges ?? edges}
                  nodeTypes={nodeTypes}
                  edgeTypes={canvasEdgeTypes}
                  {...(reporting
                    ? { onNodesChange: onReportNodesChange }
                    : { onNodesChange, onEdgesChange, onSelectionChange })}
                  onConnect={onConnect}
                  isValidConnection={(connection) =>
                    canConnect(
                      {
                        source: connection.source,
                        target: connection.target,
                        sourceHandle: connection.sourceHandle ?? null,
                      },
                      nodes,
                      edges,
                    )
                  }
                  nodeClickDistance={4}
                  nodeDragThreshold={4}
                  onNodeDragStart={() => {
                    dragging.current = true;
                  }}
                  onNodeDragStop={() => {
                    dragging.current = false;
                    setNodes((current) => [...current]);
                  }}
                  onNodeClick={(_, node) => {
                    if (node.type === 'sequence') openSequence(node.id);
                    else if (reporting && node.type !== 'note') setDrillNode(node.id);
                  }}
                  nodesDraggable={!canvasReadOnly}
                  nodesConnectable={!canvasReadOnly}
                  edgesReconnectable={false}
                  deleteKeyCode={canvasReadOnly ? null : ['Backspace', 'Delete']}
                  snapToGrid
                  snapGrid={[16, 16]}
                  defaultEdgeOptions={{
                    type: 'insertable',
                    animated: reporting,
                    markerEnd: { type: MarkerType.ArrowClosed },
                  }}
                  colorMode={resolvedTheme}
                  fitView={viewports.current[view] === undefined}
                  {...(viewports.current[view] && {
                    defaultViewport: viewports.current[view],
                  })}
                  fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
                  minZoom={0.2}
                  maxZoom={2}
                  proOptions={{ hideAttribution: true }}
                >
                  <Background gap={16} size={1} />
                  <Controls showInteractive={false} />
                  <MiniMap pannable zoomable className="!hidden md:!block !bg-background" />
                </ReactFlow>
                {!reporting && graphLevel.length > 0 ? (
                  <div className="absolute bottom-3 left-1/2 w-[min(32rem,90%)] -translate-x-1/2">
                    <IssueList
                      issues={graphLevel}
                      className="rounded-lg bg-background/95 p-1 shadow"
                    />
                  </div>
                ) : null}
              </div>
              {panel !== null ? (
                <aside
                  className="flex max-h-[45%] w-full shrink-0 flex-col border-t bg-background md:max-h-none md:w-[26rem] md:border-t-0 md:border-l"
                  data-testid="side-panel"
                >
                  <div className="flex items-center gap-2 border-b px-3 py-2">
                    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{panel.title}</h2>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={t('auto.close')}
                      onClick={() => {
                        if (reporting && drillNode !== null) setDrillNode(null);
                        else {
                          setSelectedId(null);
                          setNodes((current) =>
                            current.map((n) => (n.selected ? { ...n, selected: false } : n)),
                          );
                        }
                      }}
                    >
                      <X className="size-4" aria-hidden />
                    </Button>
                  </div>
                  <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-3 [&_.grid:not([class*=grid-cols])]:grid-cols-[minmax(0,1fr)]">
                    {panel.body}
                  </div>
                </aside>
              ) : null}
            </div>
          </CanvasDragProvider>
        )}
      </div>

      <ConflictDialog
        open={snapshot.status === 'conflict'}
        busy={resolving}
        onReload={() => {
          setResolving(true);
          void sync
            .resolveWithServer()
            .then((server) => applyGraph(server.graph, false))
            .catch((error: unknown) => toast.error(errorMessage(t, error)))
            .finally(() => setResolving(false));
        }}
        onKeep={() => {
          setResolving(true);
          void sync
            .resolveKeepMine()
            .catch((error: unknown) => toast.error(errorMessage(t, error)))
            .finally(() => setResolving(false));
        }}
      />
      {dialog === 'settings' ? (
        <SettingsDialog
          automation={detail}
          open
          onOpenChange={(open) => !open && setDialog(null)}
          onSave={async (input) => {
            await sync.flush();
            const updated = await api.update(automationId, input);
            sync.acceptSettingsDraft({
              revision: updated.draft_revision,
              graph: updated.draft_graph,
            });
          }}
          disabled={canvasReadOnly}
        />
      ) : null}
      <VersionsDialog
        automation={detail}
        open={dialog === 'versions'}
        onOpenChange={(open) => !open && setDialog(null)}
        canRestore={!canvasReadOnly}
        onRestored={(restored) => {
          sync.reset({ revision: restored.draft_revision, graph: restored.draft_graph });
          applyGraph(restored.draft_graph, false);
        }}
      />
      {dialog === 'enroll' ? (
        <EnrollDialog
          automationId={automationId}
          nodes={graph.nodes}
          open
          onOpenChange={(open) => !open && setDialog(null)}
        />
      ) : null}
      <ShortcutsDialog
        open={dialog === 'shortcuts'}
        onOpenChange={(open) => !open && setDialog(null)}
      />
      <DashboardConfirmDialog
        open={dialog === 'unpublish'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('auto.editor.unpublish')}
        description={t('auto.unpublish.confirm')}
        confirmLabel={t('auto.editor.unpublish')}
        cancelLabel={t('auto.cancel')}
        tone="danger"
        onConfirm={() => {
          setDialog(null);
          void unpublish();
        }}
      />
    </CanvasContext.Provider>
  );
}
