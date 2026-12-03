import { Mark, mergeAttributes, type Editor } from '@tiptap/core';

const NAMED_COLORS = new Set(['primary', 'soft', 'button']);

/** CSS of a stored color: brand colors by name follow the variables set by the editor. */
export function cssColor(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  if (NAMED_COLORS.has(value)) return `var(--amable-email-${value})`;
  return /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,]+\))$/i.test(value.trim()) ? value : undefined;
}

/**
 * Text color and size in emails. Only markup copied from this editor is
 * parsed: pasted pages would otherwise bring their own colors along.
 */
export const EmailTextStyle = Mark.create({
  name: 'textStyle',
  addAttributes: () => ({
    color: { default: null, parseHTML: (el) => el.getAttribute('data-color') },
    fontSize: { default: null, parseHTML: (el) => el.getAttribute('data-size') },
  }),
  parseHTML: () => [{ tag: 'span[data-email-text]' }],
  renderHTML: ({ mark }) => {
    const color = cssColor(mark.attrs['color']);
    const size = /^\d+px$/.test(String(mark.attrs['fontSize'])) ? mark.attrs['fontSize'] : null;
    return [
      'span',
      mergeAttributes({
        'data-email-text': '',
        ...(mark.attrs['color'] ? { 'data-color': mark.attrs['color'] } : {}),
        ...(mark.attrs['fontSize'] ? { 'data-size': mark.attrs['fontSize'] } : {}),
        style: [color ? `color:${color}` : '', size ? `font-size:${size};line-height:1.4` : '']
          .filter(Boolean)
          .join(';'),
      }),
      0,
    ];
  },
});

/** Changes only the given values: each piece of the selection keeps its other one. */
export function setTextStyle(
  editor: Editor,
  patch: { readonly color?: string | null; readonly fontSize?: string | null },
): void {
  editor
    .chain()
    .setMark('textStyle', patch)
    .command(({ tr }) => {
      const { from, to } = tr.selection;
      tr.doc.nodesBetween(from, to, (node, pos) => {
        const mark = node.marks.find(({ type }) => type.name === 'textStyle');
        if (mark && mark.attrs['color'] === null && mark.attrs['fontSize'] === null) {
          tr.removeMark(Math.max(from, pos), Math.min(to, pos + node.nodeSize), mark);
        }
      });
      return true;
    })
    .run();
}
