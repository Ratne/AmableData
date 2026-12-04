import type { StepType } from '@amable/api-types';
import { cn } from '@amable/ui';
import { Input } from '@amable/ui/ui/input';
import { useDraggable } from '@dnd-kit/core';
import { GripVertical, Search } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { STEP_GROUPS } from '../lib/defaults';
import { StepIcon } from './node-icons';

export type SequenceDrag = { kind: 'new'; type: StepType } | { kind: 'step'; stepId: string };

function Choice({
  type,
  draggable,
  disabled,
  onAdd,
}: {
  type: StepType;
  draggable: boolean;
  disabled: boolean;
  onAdd: (type: StepType) => void;
}) {
  const { t } = useI18n();
  const label = t(`auto.step.${type}`);
  const data: SequenceDrag = { kind: 'new', type };
  const drag = useDraggable({ id: `palette:${type}`, data, disabled: disabled || !draggable });
  return (
    <button
      type="button"
      ref={drag.setNodeRef}
      {...drag.listeners}
      onClick={() => onAdd(type)}
      disabled={disabled}
      data-testid={draggable ? `sequence-palette-${type}` : undefined}
      className={cn(
        'flex min-h-11 w-full items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left text-sm hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
        draggable ? 'touch-pan-y cursor-grab active:cursor-grabbing' : 'cursor-pointer',
        drag.isDragging && 'opacity-40',
      )}
    >
      <StepIcon type={type} className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">{label}</span>
      {draggable ? <GripVertical className="size-4 text-muted-foreground" aria-hidden /> : null}
    </button>
  );
}

export function SequenceStepPicker({
  draggable = false,
  disabled,
  onAdd,
}: {
  draggable?: boolean;
  disabled: boolean;
  onAdd: (type: StepType) => void;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase(locale);
  const groups = STEP_GROUPS.map(({ id, types }) => ({
    id,
    types: types.filter((type) =>
      t(`auto.step.${type}`).toLocaleLowerCase(locale).includes(needle),
    ),
  })).filter((group) => group.types.length > 0);

  return (
    <>
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          aria-label={t('auto.seq.search')}
          placeholder={t('auto.seq.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-10 pl-8"
        />
      </div>
      {groups.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">{t('auto.seq.noResults')}</p>
      ) : (
        <div className="grid gap-3">
          {groups.map(({ id, types }) => (
            <section key={id} className="grid gap-1">
              <h3 className="text-xs font-medium text-muted-foreground">
                {t(`auto.stepGroup.${id}`)}
              </h3>
              {types.map((type) => (
                <Choice
                  key={type}
                  type={type}
                  draggable={draggable}
                  disabled={disabled}
                  onAdd={onAdd}
                />
              ))}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
