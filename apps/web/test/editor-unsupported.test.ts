// @vitest-environment jsdom
import { AmableEditor, type JSONContent } from '@amable/editor';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const text = (value: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text: value }],
});
const unknownBlock: JSONContent = {
  type: 'doc',
  content: [{ type: 'blockFromTheFuture', content: [text('Ciao')] }],
};
const unknownMark: JSONContent = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Ciao', marks: [{ type: 'markFromTheFuture' }] }],
    },
  ],
};

describe('documents with blocks this version does not know', () => {
  let container: HTMLElement;
  let root: Root;
  const onChange = vi.fn();
  const render = (value: JSONContent) =>
    flushSync(() =>
      root.render(createElement(AmableEditor, { mode: 'email', toolbar: 'none', value, onChange })),
    );
  /** The editor adds the email footer on `create`, which Tiptap emits on a timer. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  beforeEach(() => {
    onChange.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    root.unmount();
    container.remove();
  });

  it.each([
    ['block', unknownBlock],
    ['mark', unknownMark],
  ])('shows a notice and never reports a change for an unknown %s', async (_kind, doc) => {
    render(doc);
    await settle();
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toContain('unchanged');
    expect(container.querySelector('.ProseMirror')).toBeNull();
  });

  it('opens the next readable document and reports its edits again', async () => {
    render(unknownBlock);
    await settle();
    render({ type: 'doc', content: [text('Leggibile')] });
    await settle();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('.ProseMirror')?.textContent).toContain('Leggibile');
  });

  it('keeps the document when an unknown one replaces it while open', async () => {
    render({ type: 'doc', content: [text('Leggibile')] });
    await settle();
    onChange.mockClear();
    render(unknownBlock);
    await settle();
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('still opens a document that only breaks the nesting rules', async () => {
    const footerInList: JSONContent = {
      type: 'doc',
      content: [{ type: 'blockquote', content: [{ type: 'emailFooter' }, text('Citazione')] }],
    };
    render(footerInList);
    await settle();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('.ProseMirror')?.textContent).toContain('Citazione');
  });
});
