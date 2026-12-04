import { describe, expect, it } from 'vitest';
import { defaultStep } from '../../src/features/automations/lib/defaults';
import { moveStepToSlot } from '../../src/features/automations/lib/sequence-order';

const steps = [
  defaultStep('delay', 'wait'),
  defaultStep('send_email', 'first-email'),
  defaultStep('send_email', 'second-email'),
  defaultStep('end', 'finish'),
];

describe('moving a sequence step into an insertion slot', () => {
  it('moves forwards across a slot without changing any step IDs or configuration', () => {
    const reordered = moveStepToSlot(steps, 'wait', 3);
    expect(reordered).toEqual([steps[1], steps[2], steps[0], steps[3]]);
    expect(reordered[2]).toBe(steps[0]);
    expect(steps.map((step) => step.id)).toEqual(['wait', 'first-email', 'second-email', 'finish']);
  });

  it('moves backwards to the first slot and forwards to the last slot', () => {
    expect(moveStepToSlot(steps, 'second-email', 0)).toEqual([
      steps[2],
      steps[0],
      steps[1],
      steps[3],
    ]);
    expect(moveStepToSlot(steps, 'first-email', 4)).toEqual([
      steps[0],
      steps[2],
      steps[3],
      steps[1],
    ]);
  });

  it('keeps the existing order for adjacent slots, a missing step or an invalid drop', () => {
    expect(moveStepToSlot(steps, 'first-email', 1)).toBe(steps);
    expect(moveStepToSlot(steps, 'first-email', 2)).toBe(steps);
    expect(moveStepToSlot(steps, 'missing', 4)).toBe(steps);
    expect(moveStepToSlot(steps, 'wait', 5)).toBe(steps);
    expect(moveStepToSlot(steps, 'wait', 1.5)).toBe(steps);
  });
});
