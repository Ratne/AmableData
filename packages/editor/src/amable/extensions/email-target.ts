import {
  columnBox,
  columnShares,
  columnsGap,
  EMAIL_NODES,
  LIQUID_NODES,
  sectionBox,
} from '@amable/email-render';
import { Extension, type Editor, type JSONContent } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state';
import { findWrapping } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorLabels } from '../labels';

/**
 * Which block the settings panel is about: the selected image, button or
 * spacer, or the innermost columns or section around the cursor. The author
 * can climb to an outer block from the panel; that choice lasts until the
 * selection moves.
 */

export interface EmailTarget {
  readonly pos: number;
  readonly node: PmNode;
}

const LEAVES = new Set<string>(['image', EMAIL_NODES.button, EMAIL_NODES.spacer]);
const CONTAINERS = new Set<string>([EMAIL_NODES.section, EMAIL_NODES.columns]);

/** `undefined`: follow the selection; `null`: the whole email; a number: that block. */
type Choice = number | null | undefined;
const key = new PluginKey<Choice>('emailTarget');

/** Blocks with settings around the selection, outermost first. */
function selectionPath(state: EditorState): EmailTarget[] {
  const { $from } = state.selection;
  const path: EmailTarget[] = [];
  for (let depth = 1; depth <= $from.depth; depth += 1) {
    const node = $from.node(depth);
    if (CONTAINERS.has(node.type.name)) path.push({ pos: $from.before(depth), node });
  }
  if (state.selection instanceof NodeSelection) {
    const { node, from } = state.selection;
    if (LEAVES.has(node.type.name) || CONTAINERS.has(node.type.name))
      path.push({ pos: from, node });
  }
  return path;
}

/** The blocks to show in the breadcrumb, ending with the one being edited; empty for the whole email. */
export function emailPath(state: EditorState): EmailTarget[] {
  const path = selectionPath(state);
  const choice = key.getState(state);
  if (choice === undefined) return path;
  if (choice === null) return [];
  const index = path.findIndex(({ pos }) => pos === choice);
  return index === -1 ? path : path.slice(0, index + 1);
}

function emailTarget(state: EditorState): EmailTarget | null {
  return emailPath(state).at(-1) ?? null;
}

export function chooseEmailTarget(editor: Editor, pos: number | null): void {
  editor.view.dispatch(editor.state.tr.setMeta(key, { pos }));
}

const EMPTY_AREA = '.amable-email-column, .amable-email-section-content';

export interface EmailTargetOptions {
  readonly labels: EditorLabels;
}

export function targetLabel(node: PmNode, labels: EditorLabels): string {
  switch (node.type.name) {
    case EMAIL_NODES.section:
      return labels.section;
    case EMAIL_NODES.columns:
      return labels.columns;
    case EMAIL_NODES.button:
      return labels.button;
    case EMAIL_NODES.spacer:
      return labels.spacer;
    default:
      return labels.image;
  }
}

export const EmailTargetExtension = Extension.create<EmailTargetOptions>({
  name: 'emailTarget',
  addProseMirrorPlugins() {
    const { labels } = this.options;
    return [
      new Plugin<Choice>({
        key,
        state: {
          init: () => undefined,
          apply(tr, choice) {
            const meta = tr.getMeta(key) as { pos: number | null } | undefined;
            if (meta !== undefined) return meta.pos;
            if (tr.selectionSet || choice === undefined) return undefined;
            if (choice === null) return null;
            const mapped = tr.mapping.mapResult(choice);
            return mapped.deleted ? undefined : mapped.pos;
          },
        },
        props: {
          // A click on the empty part of a column or section goes to its last line. Left to
          // the browser, the selected image or button stays selected and typing replaces it.
          handleClick: (view, _pos, event) => {
            const area = event.target;
            if (!(area instanceof HTMLElement) || !area.matches(EMPTY_AREA)) return false;
            const end = view.state.doc.resolve(view.posAtDOM(area, area.childNodes.length));
            view.dispatch(view.state.tr.setSelection(Selection.near(end, -1)));
            view.focus();
            return true;
          },
          decorations: (state) => {
            const target = this.editor.isEditable ? emailTarget(state) : null;
            if (target === null) return null;
            return DecorationSet.create(state.doc, [
              Decoration.node(target.pos, target.pos + target.node.nodeSize, {
                class: 'amable-email-active',
                'data-label': targetLabel(target.node, labels),
              }),
            ]);
          },
        },
      }),
    ];
  },
});

/** Pixels available to the block at `pos`, as the renderer computes them. */
export function availableWidth(state: EditorState, pos: number, contentWidth: number): number {
  const $pos = state.doc.resolve(pos);
  let width = contentWidth;
  const ancestors = Array.from({ length: $pos.depth }, (_, index) => $pos.node(index + 1));
  if (!ancestors.some((node) => node.type.name === EMAIL_NODES.section)) width -= 64;
  for (let depth = 1; depth <= $pos.depth; depth += 1) {
    const node = $pos.node(depth);
    const shape = { type: node.type.name, attrs: node.attrs };
    if (node.type.name === EMAIL_NODES.section) width -= sectionBox(shape).side * 2;
    if (node.type.name === EMAIL_NODES.columns && depth < $pos.depth) {
      const gaps = columnsGap(shape) * (node.childCount - 1);
      const shares = columnShares(node.attrs['widths'], node.childCount);
      const column = $pos.node(depth + 1);
      const box = columnBox({ type: column.type.name, attrs: column.attrs });
      width = Math.floor((width - gaps) * (shares[$pos.index(depth)] ?? 1)) - box.padding * 2;
    }
  }
  return Math.max(width, 24);
}

/**
 * Changes attributes in place: the selection, also of a whole block, stays.
 * The history starts a new undo step at each change of attributes, so one drag
 * of a slider would give dozens: steps with the same `composition` are grouped.
 */
export function setTargetAttrs(
  editor: Editor,
  pos: number,
  attrs: Readonly<Record<string, unknown>>,
): void {
  const { tr } = editor.state;
  for (const [name, value] of Object.entries(attrs)) tr.setNodeAttribute(pos, name, value);
  tr.setMeta('composition', `${String(pos)}:${Object.keys(attrs).join()}`);
  editor.view.dispatch(tr);
}

const FRAME = new Set<string>([EMAIL_NODES.header, EMAIL_NODES.footer, EMAIL_NODES.preheader]);

/**
 * Makes the block at `pos` the one being edited. A section or columns get the
 * cursor inside: selected as a whole, the next key typed would replace them.
 */
function selectBlock(tr: Transaction, pos: number): void {
  const node = tr.doc.nodeAt(pos);
  if (node === null) return;
  tr.setSelection(
    // Near an atom there may be no text but the one of the footer.
    node.isAtom ? NodeSelection.create(tr.doc, pos) : Selection.near(tr.doc.resolve(pos + 1)),
  );
  tr.setMeta(key, { pos }).scrollIntoView();
}

/** Swaps the block with the sibling before (-1) or after (1); false when it has nowhere to go. */
export function moveTarget(editor: Editor, pos: number, direction: -1 | 1, run = true): boolean {
  const { doc, tr } = editor.state;
  const $pos = doc.resolve(pos);
  const node = $pos.nodeAfter;
  const sibling = $pos.parent.maybeChild($pos.index() + direction);
  // Header, preheader and footer keep their place at the ends of the email.
  if (node === null || !sibling || FRAME.has(sibling.type.name)) return false;
  if (!run) return true;
  const end = pos + node.nodeSize;
  const target = direction === -1 ? pos - sibling.nodeSize : pos + sibling.nodeSize;
  selectBlock(tr.delete(pos, end).insert(target, node), target);
  editor.view.dispatch(tr);
  return true;
}

/** Nodes whose children are the blocks an author stacks one after the other. */
const STACKS = new Set<string>([
  'doc',
  EMAIL_NODES.section,
  EMAIL_NODES.column,
  EMAIL_NODES.header,
  EMAIL_NODES.footer,
  LIQUID_NODES.branch,
]);

/**
 * Adds a block after the one at the cursor, in place of it when it is an empty
 * paragraph, and returns its position. Text and selected blocks are never
 * replaced or split. A section goes to the first level that takes it, around
 * the selected text when there is any.
 */
export function insertBlock(editor: Editor, content: JSONContent): number {
  const { schema, selection, tr } = editor.state;
  const { $from, $to } = selection;
  const node = schema.nodeFromJSON(content);
  const isSection = node.type.name === EMAIL_NODES.section;
  let depth = 0;
  for (let level = 1; level <= $from.depth; level += 1) {
    const { name } = $from.node(level).type;
    if (isSection && name !== LIQUID_NODES.condition && name !== LIQUID_NODES.branch) break;
    if (STACKS.has(name)) depth = level;
  }
  if (isSection && !selection.empty && !(selection instanceof NodeSelection)) {
    const range = $from.blockRange($to, (parent) => parent === $from.node(depth));
    const wrapping = range && findWrapping(range, node.type, node.attrs);
    if (wrapping) {
      selectBlock(tr.wrap(range, wrapping), range.start);
      editor.view.dispatch(tr);
      return range.start;
    }
  }
  const current = $from.depth === depth ? $from.nodeAfter : $from.node(depth + 1);
  let pos = $from.depth === depth ? $from.pos : $from.before(depth + 1);
  const replaced = current?.type.name === 'paragraph' && current.content.size === 0;
  // Only content goes before the footer, which closes the email.
  if (current && !replaced && !(isSection && current.type.name === EMAIL_NODES.footer)) {
    pos += current.nodeSize;
  }
  tr.replaceWith(pos, replaced ? pos + current.nodeSize : pos, node);
  selectBlock(tr, pos);
  editor.view.dispatch(tr);
  return pos;
}

/** An empty paragraph after the block: the cursor cannot get there when the block is the last one. */
export function addTextBelow(editor: Editor, pos: number): void {
  const { doc, schema, tr } = editor.state;
  const node = doc.nodeAt(pos);
  const paragraph = schema.nodes['paragraph'];
  if (node === null || !paragraph) return;
  const end = pos + node.nodeSize;
  tr.insert(end, paragraph.create());
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView());
  editor.view.focus();
}

export function duplicateTarget(editor: Editor, pos: number): void {
  const { doc, tr } = editor.state;
  const node = doc.nodeAt(pos);
  if (node === null) return;
  const copy = pos + node.nodeSize;
  selectBlock(tr.insert(copy, node.copy(node.content)), copy);
  editor.view.dispatch(tr);
}

export function deleteTarget(editor: Editor, pos: number): void {
  const { doc, schema, tr } = editor.state;
  const $pos = doc.resolve(pos);
  const node = $pos.nodeAfter;
  if (node === null) return;
  const end = pos + node.nodeSize;
  const paragraph = schema.nodes['paragraph'];
  let others = 0;
  $pos.parent.forEach((child) => {
    if (child !== node && !FRAME.has(child.type.name)) others += 1;
  });
  // A column or a section cannot be left empty, and an email needs a place to write in besides the footer.
  if (others === 0 && paragraph) {
    tr.replaceWith(pos, end, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  } else tr.delete(pos, end);
  editor.view.dispatch(tr);
}
