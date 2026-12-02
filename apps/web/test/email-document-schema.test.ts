// @vitest-environment jsdom
import { EMAIL_DOCUMENT_REFERENCE } from '@amable/email-render';
import { AmableEditor } from '@amable/editor';
import { createElement, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';

type Ready = NonNullable<ComponentProps<typeof AmableEditor>['onReady']>;

it('matches the document reference to the email editor schema', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const editors: Parameters<Ready>[0][] = [];
  try {
    flushSync(() =>
      root.render(
        createElement(AmableEditor, {
          mode: 'email',
          toolbar: 'none',
          onReady: (editor) => editors.push(editor),
        }),
      ),
    );
    expect(editors).toHaveLength(1);
    const schema = editors[0]!.schema;
    const { nodes, marks } = EMAIL_DOCUMENT_REFERENCE;
    const editorNodes = Object.entries(nodes).filter(([, entry]) => !('editor' in entry));
    const editorMarks = Object.entries(marks).filter(([, entry]) => entry.editor !== false);

    expect(Object.keys(schema.nodes).sort()).toEqual(editorNodes.map(([name]) => name).sort());
    expect(Object.keys(schema.marks).sort()).toEqual(editorMarks.map(([name]) => name).sort());

    for (const [name, entry] of editorNodes) {
      const spec = schema.nodes[name]!.spec;
      expect(Object.keys(spec.attrs ?? {}).sort(), name).toEqual(
        Object.keys(entry.attributes).sort(),
      );
      expect(spec.content ?? '', name).toBe(entry.content);
    }
    for (const [name, entry] of editorMarks) {
      expect(Object.keys(schema.marks[name]!.spec.attrs ?? {}).sort(), name).toEqual(
        Object.keys(entry.attributes).sort(),
      );
    }

    for (const [name, entry] of [...editorNodes, ...editorMarks]) {
      const parsed = schema.nodeFromJSON(entry.example);
      expect(() => parsed.check(), name).not.toThrow();
      // The parser fills defaults and drops unknown attributes. Require it to preserve all supplied fields.
      expect(parsed.toJSON(), name).toMatchObject(entry.example);
    }
    expect(() => schema.nodeFromJSON(nodes.inlineImage.example).check()).toThrow(
      /Invalid content for node paragraph/,
    );
  } finally {
    root.unmount();
    container.remove();
  }
});
