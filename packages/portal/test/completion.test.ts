// @vitest-environment jsdom
import { h, render } from 'preact';
import { describe, expect, it } from 'vitest';
import { CompletionControls, type Completion } from '../src/app/Lesson';
import { PORTAL_STRINGS } from '../src/strings';

/**
 * "Mark as completed" on the lesson page (spec §5.2, accessible portal): the
 * keyboard focus stays on the control through the save and the change of
 * state, and the result is read from a status region that exists from the
 * start (a region inserted with its text is often not announced).
 */

const s = PORTAL_STRINGS.it;

describe('lesson completion controls', () => {
  it('keep the focus on the toggle and announce the result in a status always present', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const show = (completion: Completion, saving = false) =>
      render(
        h(CompletionControls, { strings: s, completion, saving, onToggle: () => undefined }),
        root,
      );

    show({ completed: false, course: null });
    const status = root.querySelector('[role="status"]');
    expect(status?.textContent).toBe('');
    const button = root.querySelector('button');
    if (button === null) throw new Error('no button');
    button.focus();

    // Saving: busy for assistive technology, still focused (a disabled control drops the focus).
    show({ completed: false, course: null }, true);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');

    show({ completed: true, course: { percent: 50, completed: false } });
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe(s.markNotCompleted);
    expect(root.querySelector('[role="status"]')).toBe(status);
    expect(status?.textContent).toBe(`${s.lessonCompleted}. 50% completato`);

    // The undo: the same control, the course again in the same region.
    show({ completed: false, course: { percent: 0, completed: false } });
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe(s.markCompleted);
    expect(status?.textContent).toBe('0% completato');

    show({ completed: true, course: { percent: 100, completed: true } });
    expect(status?.textContent).toBe(`${s.lessonCompleted}. ${s.courseCompleted}`);
    render(null, root);
    root.remove();
  });
});
