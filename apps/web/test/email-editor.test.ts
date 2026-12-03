// @vitest-environment jsdom
import { AmableEditor, type JSONContent } from '@amable/editor';
import { EMAIL_BRAND_FONTS } from '@amable/api-types';
import { EMAIL_FONTS, lintEmailDocument } from '@amable/email-render';
import { createElement, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addTextBelow,
  availableWidth,
  chooseEmailTarget,
  deleteTarget,
  duplicateTarget,
  emailPath,
  insertBlock,
  moveTarget,
  setTargetAttrs,
} from '../../../packages/editor/src/amable/extensions/email-target';
import { setTextStyle } from '../../../packages/editor/src/amable/extensions/text-style';

type Editor = Parameters<NonNullable<ComponentProps<typeof AmableEditor>['onReady']>>[0];

const text = (value: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text: value }],
});
const footer: JSONContent = { type: 'emailFooter', content: [text('Via Roma 1')] };
const section = (...content: JSONContent[]): JSONContent => ({ type: 'emailSection', content });
const columns = (...content: JSONContent[][]): JSONContent => ({
  type: 'emailColumns',
  content: content.map((blocks) => ({ type: 'emailColumn', content: blocks })),
});

describe('email blocks', () => {
  let container: HTMLElement;
  let root: Root;
  let editor: Editor;
  const onChange = vi.fn();
  const render = (doc: JSONContent) =>
    flushSync(() =>
      root.render(
        createElement(AmableEditor, {
          mode: 'email',
          toolbar: 'none',
          value: doc,
          onChange,
          onReady: (ready) => (editor = ready),
        }),
      ),
    );
  const open = (...content: JSONContent[]) =>
    render({ type: 'doc', content: [...content, footer] });
  /** Block types, with the text of paragraphs: `['A', { emailSection: ['B'] }]`. */
  const outline = (nodes: JSONContent[] = editor.getJSON().content ?? []): unknown[] =>
    nodes.map((node) =>
      node.type === 'paragraph'
        ? (node.content?.[0]?.text ?? '')
        : node.content
          ? { [node.type ?? '']: outline(node.content) }
          : node.type,
    );
  const end = { emailFooter: ['Via Roma 1'] };
  const cursorIn = (value: string) => {
    let found = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === value) found = pos + 1;
    });
    editor.commands.setTextSelection(found);
  };
  const path = () => emailPath(editor.state).map(({ node }) => node.type.name);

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

  it('adds blocks after the current one without splitting or replacing content', () => {
    open(text('Uno'), text('Due'));
    cursorIn('Uno');
    const button = insertBlock(editor, { type: 'emailButton' });
    expect(outline()).toEqual(['Uno', 'emailButton', 'Due', end]);
    // The new button is selected: the next block must not take its place.
    expect(path()).toEqual(['emailButton']);
    insertBlock(editor, { type: 'emailSpacer' });
    expect(outline()).toEqual(['Uno', 'emailButton', 'emailSpacer', 'Due', end]);
    addTextBelow(editor, button);
    insertBlock(editor, { type: 'image' });
    expect(outline()).toEqual(['Uno', 'emailButton', 'image', 'emailSpacer', 'Due', end]);
  });

  it('keeps sections at the top level, before the footer, and around the selected text', () => {
    open(section(columns([text('A')], [text('B')])));
    cursorIn('A');
    insertBlock(editor, section(text('Nuova')));
    expect(outline()).toEqual([
      { emailSection: [{ emailColumns: [{ emailColumn: ['A'] }, { emailColumn: ['B'] }] }] },
      { emailSection: ['Nuova'] },
      end,
    ]);
    cursorIn('Via Roma 1');
    insertBlock(editor, section(text('Ultima')));
    expect(outline().slice(-2)).toEqual([{ emailSection: ['Ultima'] }, end]);

    open(text('Uno'), text('Due'), text('Tre'));
    cursorIn('Uno');
    const from = editor.state.selection.from;
    cursorIn('Due');
    editor.commands.setTextSelection({ from, to: editor.state.selection.to });
    insertBlock(editor, section({ type: 'paragraph' }));
    expect(outline()).toEqual([{ emailSection: ['Uno', 'Due'] }, 'Tre', end]);
    expect(() => editor.state.doc.check()).not.toThrow();
  });

  it('moves, duplicates and deletes the block being edited', () => {
    open(text('Uno'), section(text('Due')));
    cursorIn('Due');
    expect(path()).toEqual(['emailSection']);
    const pos = emailPath(editor.state)[0]!.pos;
    expect(moveTarget(editor, pos, 1)).toBe(false);
    expect(moveTarget(editor, pos, -1)).toBe(true);
    expect(outline()).toEqual([{ emailSection: ['Due'] }, 'Uno', end]);
    duplicateTarget(editor, emailPath(editor.state)[0]!.pos);
    expect(outline()).toEqual([{ emailSection: ['Due'] }, { emailSection: ['Due'] }, 'Uno', end]);
    deleteTarget(editor, emailPath(editor.state)[0]!.pos);
    expect(outline()).toEqual([{ emailSection: ['Due'] }, 'Uno', end]);
  });

  it('never continues in the footer after a block without text, or when the email is empty', () => {
    open(text('Uno'));
    cursorIn('Uno');
    insertBlock(editor, { type: 'horizontalRule' });
    insertBlock(editor, { type: 'liquidRaw', attrs: { code: '<p>x</p>' } });
    insertBlock(editor, { type: 'emailButton' });
    expect(outline()).toEqual(['Uno', 'horizontalRule', 'liquidRaw', 'emailButton', end]);

    open({ type: 'emailButton' });
    deleteTarget(editor, 0);
    insertBlock(editor, { type: 'image' });
    expect(outline()).toEqual(['image', end]);
  });

  it('puts a section inside conditions only where the renderer spans it', () => {
    const condition = (...content: JSONContent[]): JSONContent => ({
      type: 'liquidCondition',
      content: [{ type: 'liquidBranch', content }],
    });
    open(condition(condition(text('Dentro'))));
    cursorIn('Dentro');
    insertBlock(editor, section(text('S')));
    const nested = (...content: unknown[]) => ({ liquidCondition: [{ liquidBranch: content }] });
    expect(outline()).toEqual([nested(nested('Dentro', { emailSection: ['S'] })), end]);
    expect(
      lintEmailDocument(editor.getJSON()).filter(({ severity }) => severity === 'error'),
    ).toEqual([]);

    open({ type: 'emailHeader', content: [condition(text('Testata'))] });
    cursorIn('Testata');
    insertBlock(editor, section(text('S')));
    expect(outline()).toEqual([{ emailHeader: [nested('Testata')] }, { emailSection: ['S'] }, end]);
  });

  it('changes the text color without touching the sizes, and the other way round', () => {
    const sized = {
      type: 'text',
      text: 'Grande',
      marks: [{ type: 'textStyle', attrs: { color: null, fontSize: '28px' } }],
    };
    open({ type: 'paragraph', content: [sized, { type: 'text', text: ' normale' }] });
    editor.commands.setTextSelection({ from: 1, to: 15 });
    const styles = () =>
      editor.getJSON().content?.[0]?.content?.map((node) => node.marks?.[0]?.attrs ?? null);
    setTextStyle(editor, { color: '#161616' });
    expect(styles()).toEqual([
      { color: '#161616', fontSize: '28px' },
      { color: '#161616', fontSize: null },
    ]);
    setTextStyle(editor, { color: null });
    expect(styles()).toEqual([{ color: null, fontSize: '28px' }, null]);
  });

  it('keeps the brand background of an old button when only its text color changes', () => {
    open({
      type: 'emailButton',
      attrs: {
        label: 'Apri',
        href: 'https://x.test',
        backgroundColor: '#2563eb',
        textColor: '#ffffff',
      },
    });
    flushSync(() => editor.commands.setNodeSelection(0));
    const swatch = container.querySelector<HTMLButtonElement>('[aria-label="Text color: Dark"]');
    expect(
      container.querySelector('[aria-label="Background: Default"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    swatch!.click();
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({
      backgroundColor: null,
      textColor: '#161616',
    });
  });

  it('groups the steps of one slider in one undo', () => {
    open({ type: 'emailSpacer' });
    for (const height of [30, 40, 50]) setTargetAttrs(editor, 0, { height });
    expect(editor.getJSON().content?.[0]?.attrs?.['height']).toBe(50);
    editor.commands.undo();
    expect(editor.getJSON().content?.[0]?.attrs?.['height']).toBe(24);
  });

  it('climbs to an outer block until the selection moves', () => {
    open(section(columns([text('A')], [text('B')])));
    cursorIn('A');
    expect(path()).toEqual(['emailSection', 'emailColumns']);
    chooseEmailTarget(editor, emailPath(editor.state)[0]!.pos);
    expect(path()).toEqual(['emailSection']);
    chooseEmailTarget(editor, null);
    expect(path()).toEqual([]);
    cursorIn('B');
    expect(path()).toEqual(['emailSection', 'emailColumns']);
  });

  it('knows the width left for an image, as the renderer computes it', () => {
    open(
      { type: 'image', attrs: { src: 'https://x.test/a.png' } },
      section(columns([text('A')], [text('B')])),
    );
    expect(availableWidth(editor.state, 0, 600)).toBe(536);
    cursorIn('A');
    expect(availableWidth(editor.state, editor.state.selection.$from.before(), 600)).toBe(260);
    open({
      type: 'liquidCondition',
      content: [{ type: 'liquidBranch', content: [section(text('C'))] }],
    });
    cursorIn('C');
    expect(availableWidth(editor.state, editor.state.selection.$from.before(), 600)).toBe(536);
  });

  it('replaces the style of the document together with its content', () => {
    const doc = (theme: object | null) => ({
      type: 'doc',
      attrs: { theme },
      content: [text('A'), footer],
    });
    render(doc({ primary_color: '#ff0000' }));
    const color = () =>
      container
        .querySelector<HTMLElement>('.amable-editor')!
        .style.getPropertyValue('--amable-email-primary');
    expect(color()).toBe('#ff0000');
    onChange.mockClear(); // mounting reports the unchanged document
    render(doc({ primary_color: '#00ff00' }));
    expect(editor.getJSON().attrs).toEqual({ theme: { primary_color: '#00ff00' } });
    render({ type: 'doc', content: [text('B'), footer] });
    expect(editor.getJSON().attrs).toEqual({ theme: null });
    expect(onChange).not.toHaveBeenCalled();
  });
});

it('offers for the brand exactly the fonts the renderer knows', () => {
  expect([...EMAIL_BRAND_FONTS].sort()).toEqual(Object.keys(EMAIL_FONTS).sort());
});
