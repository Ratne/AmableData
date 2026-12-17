import { cn } from '@amable/ui';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { GripVertical } from 'lucide-react';
import { useCallback, useMemo, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { moveItem } from '../lib/order';

/**
 * Vertical list reordered by dragging a grip handle (dnd-kit core, the same
 * library as the landing navigator; pointer, touch and keyboard). Each drop
 * calls `onReorder` with the whole new order.
 */
export function SortableList({
  ids,
  onReorder,
  disabled = false,
  busy = false,
  itemLabel,
  renderItem,
  className,
}: {
  ids: readonly string[];
  onReorder: (ids: string[]) => void;
  /** No reordering here (no permission, list not loaded whole): no handles. */
  disabled?: boolean;
  /** A save is running: handles stay in place but do nothing. */
  busy?: boolean;
  /** Name of an item for the handle and the screen reader announcements. */
  itemLabel: (id: string) => string;
  /** The row; `handle` is the grip (null when reordering is off). */
  renderItem: (id: string, handle: ReactNode) => ReactNode;
  className?: string;
}) {
  const { t } = useI18n();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );
  const onDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (disabled || busy || over === null || over.id === active.id) return;
      onReorder(moveItem(ids, String(active.id), String(over.id)));
    },
    [disabled, busy, ids, onReorder],
  );
  const accessibility = useMemo(() => {
    const name = (id: string | number) => itemLabel(String(id));
    type Item = { id: string | number };
    return {
      screenReaderInstructions: { draggable: t('courses.order.instructions') },
      announcements: {
        onDragStart: ({ active }: { active: Item }) =>
          t('courses.order.picked', { name: name(active.id) }),
        onDragOver: ({ active, over }: { active: Item; over: Item | null }) =>
          over === null
            ? undefined
            : t('courses.order.over', { name: name(active.id), target: name(over.id) }),
        onDragEnd: ({ active }: { active: Item }) =>
          t('courses.order.dropped', { name: name(active.id) }),
        onDragCancel: () => t('courses.order.cancelled'),
      },
    };
  }, [t, itemLabel]);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={accessibility}
    >
      <ul className={cn('grid gap-2', className)}>
        {ids.map((id) => (
          <SortableItem key={id} id={id} disabled={disabled} busy={busy} label={itemLabel(id)}>
            {(handle) => renderItem(id, handle)}
          </SortableItem>
        ))}
      </ul>
    </DndContext>
  );
}

function SortableItem({
  id,
  disabled,
  busy,
  label,
  children,
}: {
  id: string;
  disabled: boolean;
  busy: boolean;
  label: string;
  children: (handle: ReactNode) => ReactNode;
}) {
  const { t } = useI18n();
  const drag = useDraggable({ id, disabled: disabled || busy });
  const drop = useDroppable({ id, disabled: disabled || busy });
  const setRef = (element: HTMLLIElement | null) => {
    drag.setNodeRef(element);
    drop.setNodeRef(element);
  };
  const handle = disabled ? null : (
    <button
      type="button"
      ref={drag.setActivatorNodeRef}
      {...drag.listeners}
      {...drag.attributes}
      aria-label={t('courses.order.drag', { name: label })}
      aria-disabled={busy || undefined}
      title={t('courses.order.drag', { name: label })}
      className={cn(
        'shrink-0 touch-none rounded p-1 text-muted-foreground',
        busy
          ? 'cursor-wait opacity-50'
          : 'cursor-grab hover:bg-muted hover:text-foreground active:cursor-grabbing',
      )}
    >
      <GripVertical className="size-4" aria-hidden />
    </button>
  );
  const { transform } = drag;
  return (
    <li
      ref={setRef}
      data-sortable-id={id}
      style={
        transform === null
          ? undefined
          : { transform: `translate3d(${String(transform.x)}px, ${String(transform.y)}px, 0)` }
      }
      className={cn(
        // min-w-0: a long title truncates instead of widening the grid row (390 px screens).
        'min-w-0 list-none rounded-lg',
        drag.isDragging && 'relative z-10 shadow-lg',
        drop.isOver && !drag.isDragging && 'ring-2 ring-primary/60',
      )}
    >
      {children(handle)}
    </li>
  );
}
