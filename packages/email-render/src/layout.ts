import { attrBoolean, attrNumber, attrNullableString, clamp } from './attrs';
import { EMAIL_NODES, type TiptapNode } from './schema';

/** Pixel geometry of sections and columns, shared by the renderer and the editor. */

const DEFAULT_GAP = 16;

export function sectionBox(node: TiptapNode) {
  return {
    top: clamp(Math.round(attrNumber(node, 'paddingTop', 32)), 0, 120),
    bottom: clamp(Math.round(attrNumber(node, 'paddingBottom', 32)), 0, 120),
    side: clamp(Math.round(attrNumber(node, 'paddingX', 32)), 0, 120),
    radius: clamp(Math.round(attrNumber(node, 'borderRadius', 0)), 0, 60),
  };
}

export function columnBox(node: TiptapNode) {
  return {
    padding: clamp(Math.round(attrNumber(node, 'padding', 0)), 0, 60),
    radius: clamp(Math.round(attrNumber(node, 'borderRadius', 0)), 0, 60),
  };
}

export function columnsGap(node: TiptapNode): number {
  return clamp(Math.round(attrNumber(node, 'gap', DEFAULT_GAP)), 0, 60);
}

export function emailColumnNodes(node: TiptapNode): readonly TiptapNode[] {
  return (node.content ?? []).filter((child) => child.type === EMAIL_NODES.column);
}

/** Share of the width of each column, summing to 1; equal unless `widths` has one positive number per column. */
export function columnShares(widths: unknown, count: number): number[] {
  const valid =
    Array.isArray(widths) &&
    widths.length === count &&
    widths.every((width) => typeof width === 'number' && Number.isFinite(width) && width > 0);
  const values = valid ? (widths as number[]) : Array.from({ length: count }, () => 1);
  const total = values.reduce((sum, width) => sum + width, 0);
  // No column narrower than a tenth: a stray value must not squeeze the text to one letter per line.
  const shares = values.map((width) => Math.max(width / total, 0.1));
  const sum = shares.reduce((a, b) => a + b, 0);
  return shares.map((share) => share / sum);
}

/** Columns written before widths, backgrounds and stacking existed: their markup must not change. */
export function isPlainColumns(node: TiptapNode): boolean {
  return (
    !attrBoolean(node, 'stack') &&
    columnsGap(node) === DEFAULT_GAP &&
    !Array.isArray(node.attrs?.['widths']) &&
    emailColumnNodes(node).every((column) => {
      const box = columnBox(column);
      return (
        attrNullableString(column, 'backgroundColor') === null &&
        box.padding === 0 &&
        box.radius === 0
      );
    })
  );
}
