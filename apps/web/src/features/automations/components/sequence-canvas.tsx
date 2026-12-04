import type { NodeStats, Step, StepType } from '@amable/api-types';
import { cn } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  CircleAlert,
  GripVertical,
  Play,
  Plus,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import type { CanvasIssue } from '../lib/issues';
import { IssueList } from './issue-list';
import { StepIcon } from './node-icons';
import type { SequenceDrag } from './sequence-step-picker';

const EMPTY_ISSUES: readonly CanvasIssue[] = [];

export function stepName(step: Step, t: ReturnType<typeof useI18n>['t']): string {
  return step.label ?? t(`auto.step.${step.type}`);
}

function StepStats({ stats }: { stats: NodeStats | undefined }) {
  const { t } = useI18n();
  return (
    <dl className="grid grid-cols-2 gap-x-2 gap-y-1 px-3 pb-2 text-xs">
      {(['entered', 'active', 'completed', 'errors'] as const).map((metric) => (
        <div key={metric} className="flex flex-wrap items-baseline gap-x-1">
          <dt className="text-muted-foreground">{t(`auto.report.${metric}`)}</dt>
          <dd className="font-medium tabular-nums">{stats?.[metric] ?? 0}</dd>
        </div>
      ))}
    </dl>
  );
}

function SequenceStep({
  step,
  summary,
  selected,
  disabled,
  unreachable,
  problems,
  stats,
  onSelect,
}: {
  step: Step;
  summary: string;
  selected: boolean;
  disabled: boolean;
  unreachable: boolean;
  problems: readonly CanvasIssue[];
  stats?: ReadonlyMap<string, NodeStats>;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const name = stepName(step, t);
  const data: SequenceDrag = { kind: 'step', stepId: step.id };
  const drag = useDraggable({ id: `step:${step.id}`, data, disabled });
  const hasError = problems.some((issue) => issue.severity === 'error');
  return (
    <div
      ref={drag.setNodeRef}
      className={cn(
        'min-w-0 flex-1 rounded-lg border bg-card',
        hasError && 'border-destructive',
        selected && 'bg-primary/5 ring-1 ring-primary',
        unreachable && 'border-dashed',
        drag.isDragging && 'opacity-40',
      )}
    >
      <div className="flex min-h-[4.25rem] items-center">
        <button
          type="button"
          data-testid="step-row"
          data-step-id={step.id}
          aria-pressed={selected}
          onClick={onSelect}
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-2 pl-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
        >
          <StepIcon type={step.type} className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-sm font-medium wrap-break-word" title={name}>
              {name}
            </span>
            {summary ? (
              <span
                className="line-clamp-3 text-xs wrap-break-word text-muted-foreground"
                title={summary}
              >
                {summary}
              </span>
            ) : null}
            {unreachable ? (
              <span className="block text-xs text-muted-foreground">
                {t('auto.seq.unreachable')}
              </span>
            ) : null}
          </span>
          {problems.length > 0 ? (
            <span
              className={cn(
                'flex shrink-0 items-center gap-0.5 text-xs',
                hasError ? 'text-destructive' : 'text-amber-700 dark:text-amber-400',
              )}
              title={problems.map((issue) => issue.message).join('\n')}
            >
              <CircleAlert className="size-3.5" aria-hidden /> {problems.length}
            </span>
          ) : null}
        </button>
        {disabled ? (
          <span className="w-2" />
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            ref={drag.setActivatorNodeRef}
            {...drag.listeners}
            aria-label={t('auto.seq.dragStep', { name })}
            onClick={onSelect}
            className="size-11 touch-none cursor-grab text-muted-foreground active:cursor-grabbing"
            data-testid="sequence-step-grip"
          >
            <GripVertical className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      {stats ? <StepStats stats={stats.get(step.id)} /> : null}
    </div>
  );
}

type Direction = 'right' | 'left' | 'down';

function StepConnector({ direction, children }: { direction: Direction; children?: ReactNode }) {
  const vertical = direction === 'down';
  const Arrow = direction === 'left' ? ArrowLeft : direction === 'right' ? ArrowRight : ArrowDown;

  return (
    <span
      className={cn(
        'absolute z-10 flex items-center justify-center',
        vertical
          ? '-top-14 left-1/2 h-14 w-12 -translate-x-1/2'
          : 'top-1/2 h-12 w-14 -translate-y-1/2',
        direction === 'right' && '-left-14',
        direction === 'left' && '-right-14',
      )}
    >
      <span
        aria-hidden
        className={cn('absolute bg-border', vertical ? 'h-full w-px' : 'h-px w-full')}
      />
      <Arrow
        aria-hidden
        className={cn(
          'absolute size-3 text-muted-foreground',
          direction === 'down' && '-bottom-px',
          direction === 'right' && '-right-px',
          direction === 'left' && '-left-px',
        )}
      />
      {children}
    </span>
  );
}

function StepSlot({
  slot,
  active,
  children,
  className,
}: {
  slot: number;
  active: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const drop = useDroppable({ id: slot, disabled: !active });
  return (
    <span
      ref={drop.setNodeRef}
      data-testid="sequence-drop-slot"
      data-slot-index={slot}
      className={cn(
        'relative grid min-h-11 min-w-11 place-items-center rounded-lg',
        active && !children && 'border border-dashed border-primary',
        drop.isOver && 'bg-primary/15 ring-2 ring-primary',
        className,
      )}
    >
      {children}
    </span>
  );
}

function cell(index: number, columns: number): { style: CSSProperties; direction: Direction } {
  const row = Math.floor(index / columns);
  const offset = index % columns;
  const forward = row % 2 === 0;
  return {
    style: { gridRow: row + 1, gridColumn: forward ? offset + 1 : columns - offset },
    direction: offset === 0 ? 'down' : forward ? 'right' : 'left',
  };
}

export function SequenceDragPreview({ type, label }: { type: StepType; label: string }) {
  return (
    <div className="flex max-w-64 items-center gap-2 rounded-lg border border-primary bg-card px-3 py-2.5 text-sm font-medium shadow-md">
      <StepIcon type={type} className="size-4 shrink-0 text-primary" />
      <span className="truncate">{label}</span>
    </div>
  );
}

export function SequenceCanvas({
  steps,
  disabled,
  canAdd,
  desktop,
  dragging,
  issues,
  stepIssues,
  selectedStepId,
  onSelectStep,
  onPick,
  summary,
  stats,
}: {
  steps: Step[];
  disabled: boolean;
  canAdd: boolean;
  desktop: boolean;
  dragging: SequenceDrag | null;
  issues: readonly CanvasIssue[];
  stepIssues: ReadonlyMap<string, readonly CanvasIssue[]>;
  selectedStepId: string | null;
  onSelectStep: (id: string) => void;
  onPick: (slot: number, opener: HTMLButtonElement) => void;
  summary: (step: Step) => string;
  stats?: ReadonlyMap<string, NodeStats>;
}) {
  const { t } = useI18n();
  const surface = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  const firstEnd = steps.findIndex(({ type }) => type === 'end');

  useLayoutEffect(() => {
    const element = surface.current;
    if (!desktop || element === null) return;
    // Fit as many full-size cards as the canvas allows, including side panels and gaps.
    const measure = () =>
      setColumns(Math.min(5, Math.max(1, Math.floor(element.clientWidth / 216))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [desktop]);

  const columnCount = desktop ? columns : 1;
  const tail = cell(steps.length + 1, columnCount);
  const dragIndex =
    dragging?.kind === 'step' ? steps.findIndex(({ id }) => id === dragging.stepId) : -1;
  const dragAllowed = (slot: number) =>
    dragging?.kind === 'new'
      ? canAdd
      : dragIndex >= 0 && slot !== dragIndex && slot !== dragIndex + 1;

  useLayoutEffect(() => {
    if (selectedStepId === null) return;
    const control = surface.current?.querySelector<HTMLButtonElement>(
      `[data-step-id="${CSS.escape(selectedStepId)}"]`,
    );
    control?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedStepId, columnCount, steps]);

  return (
    <div
      ref={surface}
      className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-muted/20 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px] p-4 lg:p-6"
      data-testid="sequence-canvas"
    >
      <IssueList issues={issues} className="mb-4" />
      {!canAdd && !disabled ? (
        <p className="mb-4 text-sm text-muted-foreground">{t('auto.seq.limit')}</p>
      ) : null}
      <ol
        aria-label={t('auto.seq.steps')}
        className="mx-auto grid max-w-6xl gap-14"
        style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
        data-testid="step-list"
      >
        <li className="flex min-h-[4.25rem] items-center justify-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium">
          <Play className="size-4 text-emerald-700 dark:text-emerald-400" aria-hidden />
          {t('auto.seq.start')}
        </li>
        {steps.map((step, index) => {
          const placement = cell(index + 1, columnCount);
          return (
            <li key={step.id} style={placement.style} className="relative flex min-w-0">
              <StepConnector direction={placement.direction}>
                {!disabled ? (
                  <StepSlot slot={index} active={dragAllowed(index)}>
                    {canAdd ? (
                      <Button
                        variant="outline"
                        size="icon"
                        type="button"
                        aria-label={t('auto.seq.insertBefore', { name: stepName(step, t) })}
                        onClick={(event) => onPick(index, event.currentTarget)}
                        className="size-11 bg-background"
                      >
                        <Plus className="size-4" aria-hidden />
                      </Button>
                    ) : null}
                  </StepSlot>
                ) : null}
              </StepConnector>
              <SequenceStep
                step={step}
                summary={summary(step)}
                selected={step.id === selectedStepId}
                disabled={disabled}
                unreachable={firstEnd >= 0 && index > firstEnd}
                problems={stepIssues.get(step.id) ?? EMPTY_ISSUES}
                {...(stats === undefined ? {} : { stats })}
                onSelect={() => onSelectStep(step.id)}
              />
            </li>
          );
        })}
        {!disabled ? (
          <li style={tail.style} className="relative flex min-h-11 items-center justify-center">
            <StepConnector direction={tail.direction} />
            <StepSlot slot={steps.length} active={dragAllowed(steps.length)} className="w-full">
              {canAdd ? (
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto min-h-11 w-full border-dashed bg-background py-2 whitespace-normal"
                  onClick={(event) => onPick(steps.length, event.currentTarget)}
                >
                  {t('auto.seq.addStep')}
                </Button>
              ) : null}
            </StepSlot>
          </li>
        ) : null}
      </ol>
      {steps.length === 0 ? (
        <p className="mt-4 text-center text-sm text-muted-foreground">{t('auto.seq.empty')}</p>
      ) : null}
    </div>
  );
}
