import type { Step } from '@amable/api-types';

/** Slots use indices before removing the dragged step. */
export function moveStepToSlot(steps: Step[], stepId: string, slot: number): Step[] {
  const index = steps.findIndex((step) => step.id === stepId);
  if (index < 0 || !Number.isInteger(slot) || slot < 0 || slot > steps.length) return steps;
  const target = slot > index ? slot - 1 : slot;
  if (target === index) return steps;
  const next = [...steps];
  const [moved] = next.splice(index, 1);
  if (moved === undefined) return steps;
  next.splice(target, 0, moved);
  return next;
}
