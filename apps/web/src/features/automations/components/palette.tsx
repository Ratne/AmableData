import { cn } from '@amable/ui';
import { Input } from '@amable/ui/ui/input';
import { useDraggable } from '@dnd-kit/core';
import { Diamond, GripVertical, ListOrdered, Search, StickyNote } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { GOAL_TYPES, type PaletteItem } from '../lib/defaults';
import type { CanvasPaletteDrag } from './canvas-drag';
import { GoalIcon } from './node-icons';

interface PaletteEntry extends CanvasPaletteDrag {
  icon: ReactNode;
  tone: string;
}

function Item({ entry, onAdd }: { entry: PaletteEntry; onAdd: (item: PaletteItem) => void }) {
  const { item, label, icon, tone } = entry;
  const id = item.kind === 'goal' ? item.trigger : item.kind;
  const drag = useDraggable({ id: `canvas-palette-${id}`, data: { item, label } });
  return (
    <button
      ref={drag.setNodeRef}
      type="button"
      {...drag.listeners}
      {...drag.attributes}
      onClick={() => onAdd(item)}
      className={cn(
        'flex min-h-11 shrink-0 cursor-grab items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-left text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing md:min-h-9',
        drag.isDragging && 'opacity-50',
      )}
      data-testid={`palette-${id}`}
    >
      <span className={cn('flex size-5 shrink-0 items-center justify-center rounded', tone)}>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <GripVertical className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

/** Search tiles by name, then click to add or drag into position on the canvas. */
export function Palette({ onAdd }: { onAdd: (item: PaletteItem) => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const groups: { title: string; entries: PaletteEntry[] }[] = [
    {
      title: t('auto.palette.flow'),
      entries: [
        {
          item: { kind: 'sequence' },
          icon: <ListOrdered className="size-3.5" aria-hidden />,
          label: t('auto.palette.sequence'),
          tone: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
        },
        {
          item: { kind: 'decision' },
          icon: <Diamond className="size-3.5" aria-hidden />,
          label: t('auto.palette.decision'),
          tone: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
        },
        {
          item: { kind: 'note' },
          icon: <StickyNote className="size-3.5" aria-hidden />,
          label: t('auto.palette.note'),
          tone: 'bg-yellow-400/20 text-yellow-700 dark:text-yellow-300',
        },
      ],
    },
    {
      title: t('auto.palette.goals'),
      entries: GOAL_TYPES.map((type) => ({
        item: { kind: 'goal', trigger: type },
        icon: <GoalIcon type={type} className="size-3.5" />,
        label: t(`auto.goal.${type}`),
        tone: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      })),
    },
  ];
  const matching = groups
    .map(({ title, entries }) => ({
      title,
      entries: entries.filter(({ label }) => label.toLocaleLowerCase().includes(needle)),
    }))
    .filter(({ entries }) => entries.length > 0);

  return (
    <aside
      className="flex w-full shrink-0 flex-col border-b bg-background md:w-52 md:border-r md:border-b-0"
      aria-label={t('auto.palette.hint')}
    >
      <div className="relative m-2">
        <Search
          className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={query}
          aria-label={t('auto.palette.search')}
          placeholder={t('auto.palette.search')}
          onChange={(event) => setQuery(event.target.value)}
          className="h-9 pl-8 text-sm"
        />
      </div>
      <div className="flex min-h-0 items-center gap-2 overflow-auto px-2 pb-2 md:flex-1 md:flex-col md:items-stretch">
        {matching.map(({ title, entries }) => (
          <div
            key={title}
            className="flex shrink-0 items-center gap-1 md:flex-col md:items-stretch"
          >
            <p className="px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground">{title}</p>
            {entries.map((entry) => (
              <Item
                key={entry.item.kind === 'goal' ? entry.item.trigger : entry.item.kind}
                entry={entry}
                onAdd={onAdd}
              />
            ))}
          </div>
        ))}
        {matching.length === 0 ? (
          <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('auto.palette.noResults')}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
