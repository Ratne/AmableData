import { cn } from '@amable/ui';
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  BaseEdge,
  EdgeToolbar,
  ViewportPortal,
  getSmoothStepPath,
  useReactFlow,
  type EdgeProps,
  type XYPosition,
} from '@xyflow/react';
import { Plus } from 'lucide-react';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useI18n } from '../../../i18n';
import type { PaletteItem } from '../lib/defaults';

export interface CanvasPaletteDrag {
  item: PaletteItem;
  label: string;
}

interface Placement {
  at: XYPosition;
  edgeId: string | null;
}

interface EdgeActions {
  activeEdge: string | null;
  canInsertOnEdge: (id: string) => boolean;
  onInsertOnEdge: (id: string, at: XYPosition) => void;
}

const EdgeActionsContext = createContext<EdgeActions | null>(null);

const NODE_SIZE: Record<PaletteItem['kind'], { width: number; height: number }> = {
  sequence: { width: 240, height: 82 },
  decision: { width: 240, height: 114 },
  goal: { width: 240, height: 52 },
  note: { width: 220, height: 120 },
};

function snap(value: number): number {
  return Math.round(value / 16) * 16;
}

function centeredNode(point: XYPosition, kind: PaletteItem['kind']): XYPosition {
  const { width, height } = NODE_SIZE[kind];
  return { x: snap(point.x - width / 2), y: snap(point.y - height / 2) };
}

function eventPoint(event: Event): XYPosition | null {
  if ('touches' in event) {
    const touch = (event as TouchEvent).touches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  if (event instanceof MouseEvent) return { x: event.clientX, y: event.clientY };
  return null;
}

function movedPoint(event: DragMoveEvent | DragEndEvent): XYPosition | null {
  const initial = eventPoint(event.activatorEvent);
  return initial ? { x: initial.x + event.delta.x, y: initial.y + event.delta.y } : null;
}

function panSpeed(position: number, size: number): number {
  const margin = Math.min(64, size / 4);
  if (position < margin) return (1 - position / margin) * 8;
  if (position > size - margin) return (1 - (size - position) / margin) * -8;
  return 0;
}

function samePlacement(previous: Placement | null, next: Placement | null): boolean {
  return (
    previous === next ||
    (previous !== null &&
      next !== null &&
      previous.edgeId === next.edgeId &&
      previous.at.x === next.at.x &&
      previous.at.y === next.at.y)
  );
}

/** Palette gestures use screen coordinates. React Flow owns the graph and its viewport. */
export function CanvasDragProvider({
  canvasRef,
  disabled,
  canInsertOnEdge,
  onInsertOnEdge,
  onDropNode,
  children,
}: {
  canvasRef: RefObject<HTMLDivElement | null>;
  disabled: boolean;
  canInsertOnEdge: EdgeActions['canInsertOnEdge'];
  onInsertOnEdge: EdgeActions['onInsertOnEdge'];
  onDropNode: (item: PaletteItem, at: XYPosition) => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const flow = useReactFlow();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
  );
  const pointer = useRef<XYPosition | null>(null);
  const [drag, setDrag] = useState<CanvasPaletteDrag | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const clearDrag = useCallback(() => {
    pointer.current = null;
    setPlacement(null);
    setDrag(null);
  }, []);

  const locateDrop = useCallback(
    (point: XYPosition, item: PaletteItem): Placement | null => {
      const canvas = canvasRef.current;
      const hit = document.elementFromPoint(point.x, point.y);
      if (!canvas?.contains(hit) || hit?.closest('.react-flow__panel')) return null;
      const edge = hit?.closest<HTMLButtonElement>('[data-insert-edge]');
      if (edge && item.kind === 'sequence') {
        const id = edge.dataset['insertEdge'];
        if (id !== undefined && canInsertOnEdge(id)) {
          return {
            edgeId: id,
            at: { x: Number(edge.dataset['positionX']), y: Number(edge.dataset['positionY']) },
          };
        }
      }
      return {
        at: centeredNode(flow.screenToFlowPosition(point, { snapToGrid: false }), item.kind),
        edgeId: null,
      };
    },
    [canvasRef, canInsertOnEdge, flow],
  );

  useEffect(() => {
    if (disabled) clearDrag();
    if (drag === null || disabled) return;
    let frame = 0;
    function keepEditorSelection(event: KeyboardEvent) {
      if (event.key === 'Escape') event.preventDefault();
    }

    function updatePlacement() {
      const point = pointer.current;
      const canvas = canvasRef.current;
      if (point === null || canvas === null || drag === null) return;
      const next = locateDrop(point, drag.item);
      setPlacement((previous) => (samePlacement(previous, next) ? previous : next));
      if (next !== null && next.edgeId === null) {
        const box = canvas.getBoundingClientRect();
        const x = panSpeed(point.x - box.left, box.width);
        const y = panSpeed(point.y - box.top, box.height);
        if (x !== 0 || y !== 0) {
          const viewport = flow.getViewport();
          void flow.setViewport({ x: viewport.x + x, y: viewport.y + y, zoom: viewport.zoom });
        }
      }
      frame = requestAnimationFrame(updatePlacement);
    }
    frame = requestAnimationFrame(updatePlacement);
    // Let dnd-kit receive Escape while telling the editor to skip its global shortcut.
    window.addEventListener('keydown', keepEditorSelection, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', keepEditorSelection, true);
    };
  }, [canvasRef, clearDrag, disabled, drag, flow, locateDrop]);

  const edgeActions = useMemo<EdgeActions | null>(
    () =>
      disabled ? null : { activeEdge: placement?.edgeId ?? null, canInsertOnEdge, onInsertOnEdge },
    [disabled, placement?.edgeId, canInsertOnEdge, onInsertOnEdge],
  );

  function startDrag(event: DragStartEvent) {
    const data = event.active.data.current as CanvasPaletteDrag | undefined;
    if (disabled || data === undefined) return;
    pointer.current = eventPoint(event.activatorEvent);
    setDrag(data);
  }

  function finishDrag(event: DragEndEvent) {
    const point = movedPoint(event);
    clearDrag();
    if (disabled || drag === null || point === null) return;
    const drop = locateDrop(point, drag.item);
    if (drop === null) return;
    if (drop.edgeId !== null) onInsertOnEdge(drop.edgeId, drop.at);
    else onDropNode(drag.item, drop.at);
  }

  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      accessibility={{ screenReaderInstructions: { draggable: t('auto.palette.hint') } }}
      onDragStart={startDrag}
      onDragMove={(event) => {
        pointer.current = movedPoint(event);
      }}
      onDragEnd={finishDrag}
      onDragCancel={clearDrag}
    >
      <EdgeActionsContext.Provider value={edgeActions}>{children}</EdgeActionsContext.Provider>
      <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
        {drag && !placement && !disabled ? (
          <div className="w-fit rounded-md border bg-background px-3 py-2 text-sm font-medium shadow-md">
            {drag.label}
          </div>
        ) : null}
      </DragOverlay>
      {drag && placement && !disabled ? (
        <ViewportPortal>
          <div
            aria-hidden
            data-testid="canvas-drop-preview"
            className="pointer-events-none absolute grid place-items-center rounded-xl border-2 border-dashed border-primary bg-primary/10 px-2 text-center text-sm font-medium text-foreground"
            style={{
              ...NODE_SIZE[drag.item.kind],
              transform: `translate(${placement.at.x}px,${placement.at.y}px)`,
            }}
          >
            {drag.label}
          </div>
        </ViewportPortal>
      ) : null}
    </DndContext>
  );
}

const InsertableEdge = memo(function InsertableEdge(props: EdgeProps) {
  const { t } = useI18n();
  const actions = useContext(EdgeActionsContext);
  const [path, x, y] = getSmoothStepPath(props);
  const highlighted = actions?.activeEdge === props.id;
  // Give the new card space below the connector, even if the endpoints are close.
  const at = centeredNode({ x, y: y + 100 }, 'sequence');

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        style={props.style}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd}
        interactionWidth={props.interactionWidth}
      />
      {actions?.canInsertOnEdge(props.id) ? (
        <EdgeToolbar edgeId={props.id} x={x} y={y} isVisible className="nopan">
          <button
            type="button"
            aria-label={t('auto.palette.insertSequence')}
            data-insert-edge={props.id}
            data-position-x={at.x}
            data-position-y={at.y}
            data-testid={`insert-sequence-${props.id}`}
            className={cn(
              'nodrag group relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm outline-none hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-ring motion-safe:transition-colors [@media(pointer:coarse)]:size-11',
              highlighted &&
                'border-primary bg-primary text-primary-foreground hover:text-primary-foreground',
            )}
            onClick={(event) => {
              event.stopPropagation();
              actions.onInsertOnEdge(props.id, at);
            }}
          >
            <Plus className="pointer-events-none size-4" aria-hidden />
            <span
              aria-hidden
              className={cn(
                'pointer-events-none absolute top-full left-1/2 mt-1.5 hidden -translate-x-1/2 rounded-md border bg-background px-2 py-1 text-xs font-medium whitespace-nowrap text-foreground shadow-sm group-hover:block group-focus-visible:block',
                highlighted && 'block',
              )}
            >
              {t('auto.palette.insertSequence')}
            </span>
          </button>
        </EdgeToolbar>
      ) : null}
    </>
  );
});

export const canvasEdgeTypes = { insertable: InsertableEdge };
