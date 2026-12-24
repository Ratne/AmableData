import type { NodeStats, SequenceNode, Step, StepType } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { ArrowDown, ArrowUp, Copy, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { clean } from '../lib/clean';
import { defaultStep } from '../lib/defaults';
import { uniqueId } from '../lib/ids';
import type { CanvasIssue } from '../lib/issues';
import { moveStepToSlot } from '../lib/sequence-order';
import { Field, SwitchRow } from './form-bits';
import { IssueList } from './issue-list';
import { StepIcon } from './node-icons';
import { SequenceCanvas, SequenceDragPreview, stepName } from './sequence-canvas';
import { SequenceStepPicker, type SequenceDrag } from './sequence-step-picker';
import { StepForm, useStepSummary, type StepFormContext } from './step-forms';

const MAX_STEPS = 100;
const DESKTOP = '(min-width: 64rem)';
const EMPTY_ISSUES: readonly CanvasIssue[] = [];

function subscribeDesktop(notify: () => void): () => void {
  const media = window.matchMedia(DESKTOP);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

function isDesktop(): boolean {
  return window.matchMedia(DESKTOP).matches;
}

function StepInspector({
  step,
  desktop,
  onClose,
  restoreFocus,
  children,
}: {
  step: Step;
  desktop: boolean;
  onClose: () => void;
  restoreFocus: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);
  const heading = (
    <>
      <StepIcon type={step.type} className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{stepName(step, t)}</span>
    </>
  );
  const close = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-11"
      aria-label={t('auto.close')}
      ref={closeRef}
      onClick={onClose}
    >
      <X aria-hidden className="size-4" />
    </Button>
  );
  if (desktop) {
    return (
      <aside
        className="flex w-72 min-w-0 shrink-0 flex-col border-l bg-background xl:w-80"
        aria-label={stepName(step, t)}
        data-testid="sequence-inspector"
      >
        <div className="flex items-center gap-2 border-b px-3 py-1">
          <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold">
            {heading}
          </h2>
          {close}
        </div>
        <div className="min-h-0 overflow-auto p-3">{children}</div>
      </aside>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="top-auto bottom-0 max-h-[85dvh] max-w-full translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-b-none p-0 sm:max-w-lg"
        data-testid="sequence-inspector"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          closeRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <div className="flex items-center gap-2 border-b px-4 py-1">
          <DialogTitle className="flex min-w-0 flex-1 items-center gap-2 text-sm">
            {heading}
          </DialogTitle>
          {close}
        </div>
        <div className="min-h-0 overflow-auto p-4">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

/** Full-width editor for the ordered steps of a single sequence. */
export function SequencePanel({
  node,
  onChange,
  disabled,
  ctx,
  takenIds,
  issues,
  stepIssues,
  selectedStepId,
  onSelectStep,
  stats,
}: {
  node: SequenceNode;
  onChange: (node: SequenceNode, structural?: boolean) => void;
  disabled: boolean;
  ctx: StepFormContext;
  takenIds: ReadonlySet<string>;
  issues: readonly CanvasIssue[];
  stepIssues: ReadonlyMap<string, readonly CanvasIssue[]>;
  selectedStepId: string | null;
  onSelectStep: (stepId: string | null) => void;
  stats?: ReadonlyMap<string, NodeStats>;
}) {
  const { t } = useI18n();
  const summary = useStepSummary();
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktop, () => false);
  // Keep the dialog's parent mounted during rotation so its code and preview remain visible.
  const [dialogLayout, setDialogLayout] = useState<{ stepId: string; desktop: boolean } | null>(
    null,
  );
  const localTaken = useRef(new Set<string>());
  const surface = useRef<HTMLDivElement>(null);
  const insertOpener = useRef<HTMLButtonElement>(null);
  const pickedStep = useRef(false);
  const [insertSlot, setInsertSlot] = useState<number | null>(null);
  const [dragging, setDragging] = useState<SequenceDrag | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const canAdd = !disabled && node.steps.length < MAX_STEPS;
  const selectedIndex = node.steps.findIndex((step) => step.id === selectedStepId);
  const selected = node.steps[selectedIndex];
  const draggedStep =
    dragging?.kind === 'step' ? node.steps.find(({ id }) => id === dragging.stepId) : undefined;

  useEffect(() => {
    if (disabled) {
      setInsertSlot(null);
      setDragging(null);
    }
  }, [disabled]);

  useEffect(() => {
    if (dragging === null) return;
    const cancelShortcut = (event: KeyboardEvent) => {
      // dnd-kit still handles Escape. The editor shortcut ignores the same key.
      if (event.key === 'Escape') event.preventDefault();
    };
    window.addEventListener('keydown', cancelShortcut, true);
    return () => window.removeEventListener('keydown', cancelShortcut, true);
  }, [dragging]);

  const freshId = () => {
    const id = uniqueId('st', new Set([...takenIds, ...localTaken.current]));
    localTaken.current.add(id);
    return id;
  };

  const setSteps = (steps: Step[], structural = false) => {
    if (!disabled) onChange({ ...node, steps }, structural);
  };

  const insert = (step: Step, slot: number) => {
    const steps = [...node.steps];
    steps.splice(slot, 0, step);
    setSteps(steps, true);
    onSelectStep(step.id);
  };

  const add = (type: StepType, slot: number) => {
    if (!canAdd || slot < 0 || slot > node.steps.length) return;
    insert(defaultStep(type, freshId()), slot);
  };

  const move = (stepId: string, slot: number) => {
    const steps = moveStepToSlot(node.steps, stepId, slot);
    if (steps !== node.steps) setSteps(steps, true);
  };

  const updateStep = (next: Step) =>
    setSteps(node.steps.map((step) => (step.id === next.id ? next : step)));

  const endDrag = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    if (disabled || over === null || typeof over.id !== 'number') return;
    const source = active.data.current as SequenceDrag | undefined;
    if (source?.kind === 'new') add(source.type, over.id);
    if (source?.kind === 'step') move(source.stepId, over.id);
  };

  const openPicker = (slot: number, opener: HTMLButtonElement) => {
    insertOpener.current = opener;
    pickedStep.current = false;
    setInsertSlot(slot);
  };

  const nameInput = !disabled ? (
    <Field label={t('auto.seq.label')}>
      <Input
        aria-label={t('auto.seq.label')}
        value={node.label ?? ''}
        maxLength={200}
        onChange={(event) => onChange(clean({ ...node, label: event.target.value || undefined }))}
      />
    </Field>
  ) : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={({ active }) => setDragging((active.data.current as SequenceDrag) ?? null)}
      onDragEnd={endDrag}
      onDragCancel={() => setDragging(null)}
    >
      <div
        ref={surface}
        className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row"
        data-testid="sequence-editor"
      >
        {!disabled && desktop ? (
          <aside
            className="flex w-48 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3 xl:w-52"
            aria-label={t('auto.seq.steps')}
            data-testid="sequence-palette"
          >
            {nameInput}
            <SequenceStepPicker
              draggable
              disabled={!canAdd}
              onAdd={(type) => add(type, node.steps.length)}
            />
          </aside>
        ) : null}
        {!desktop && nameInput ? <div className="border-b p-3">{nameInput}</div> : null}
        <SequenceCanvas
          steps={node.steps}
          disabled={disabled}
          canAdd={canAdd}
          desktop={desktop}
          dragging={dragging}
          issues={issues.filter((issue) => issue.stepId === null)}
          stepIssues={stepIssues}
          selectedStepId={selectedStepId}
          onSelectStep={onSelectStep}
          onPick={openPicker}
          summary={summary}
          stats={stats}
        />
        {selected ? (
          <StepInspector
            key={selected.id}
            step={selected}
            desktop={dialogLayout?.stepId === selected.id ? dialogLayout.desktop : desktop}
            onClose={() => onSelectStep(null)}
            restoreFocus={() => {
              const editor = surface.current;
              if (!editor) return;
              const same = editor.querySelector<HTMLButtonElement>(
                `[data-step-id="${CSS.escape(selected.id)}"]`,
              );
              const steps = editor.querySelectorAll<HTMLButtonElement>('[data-step-id]');
              const nearest = steps[Math.min(selectedIndex, steps.length - 1)];
              const addFirst = editor.querySelector<HTMLButtonElement>(
                '[data-slot-index="0"] button',
              );
              (same ?? nearest ?? addFirst)?.focus();
            }}
          >
            <div
              className="grid gap-3 [&_.grid:not([class*=grid-cols])]:grid-cols-[minmax(0,1fr)]"
              data-testid="step-form"
            >
              <IssueList issues={stepIssues.get(selected.id) ?? EMPTY_ISSUES} />
              <StepForm
                step={selected}
                disabled={disabled}
                ctx={{
                  ...ctx,
                  onCodeDialogChange: (open) =>
                    setDialogLayout(open ? { stepId: selected.id, desktop } : null),
                }}
                onChange={updateStep}
              />
              <Field label={t('auto.seq.stepLabel')}>
                <Input
                  aria-label={t('auto.seq.stepLabel')}
                  value={selected.label ?? ''}
                  disabled={disabled}
                  maxLength={200}
                  onChange={(event) =>
                    updateStep(clean({ ...selected, label: event.target.value || undefined }))
                  }
                />
              </Field>
              {selected.type !== 'end' ? (
                <SwitchRow
                  label={t('auto.seq.continueOnError')}
                  checked={selected.continue_on_error === true}
                  disabled={disabled}
                  onChange={(on) =>
                    updateStep(clean({ ...selected, continue_on_error: on || undefined }))
                  }
                />
              ) : null}
              {!disabled ? (
                <div className="flex flex-wrap gap-1 border-t pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    disabled={selectedIndex === 0}
                    onClick={() => move(selected.id, selectedIndex - 1)}
                  >
                    <ArrowUp aria-hidden /> {t('auto.seq.moveBefore')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    disabled={selectedIndex === node.steps.length - 1}
                    onClick={() => move(selected.id, selectedIndex + 2)}
                  >
                    <ArrowDown aria-hidden /> {t('auto.seq.moveAfter')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    disabled={!canAdd}
                    onClick={() => insert({ ...selected, id: freshId() }, selectedIndex + 1)}
                  >
                    <Copy aria-hidden /> {t('auto.duplicate')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-11 text-destructive"
                    onClick={() => {
                      setSteps(
                        node.steps.filter((step) => step.id !== selected.id),
                        true,
                      );
                      onSelectStep(null);
                    }}
                  >
                    <Trash2 aria-hidden /> {t('auto.delete')}
                  </Button>
                </div>
              ) : null}
            </div>
          </StepInspector>
        ) : null}
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging?.kind === 'new' ? (
          <SequenceDragPreview type={dragging.type} label={t(`auto.step.${dragging.type}`)} />
        ) : draggedStep ? (
          <SequenceDragPreview type={draggedStep.type} label={stepName(draggedStep, t)} />
        ) : null}
      </DragOverlay>
      <Dialog
        open={insertSlot !== null && canAdd}
        onOpenChange={(open) => {
          if (!open) setInsertSlot(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="max-h-[85dvh] gap-3 overflow-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (desktop || !pickedStep.current) insertOpener.current?.focus();
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{t('auto.seq.addStep')}</DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11"
              aria-label={t('auto.close')}
              onClick={() => setInsertSlot(null)}
            >
              <X className="size-4" aria-hidden />
            </Button>
          </div>
          <SequenceStepPicker
            disabled={!canAdd}
            onAdd={(type) => {
              if (insertSlot === null) return;
              pickedStep.current = true;
              add(type, insertSlot);
              setInsertSlot(null);
            }}
          />
        </DialogContent>
      </Dialog>
    </DndContext>
  );
}
