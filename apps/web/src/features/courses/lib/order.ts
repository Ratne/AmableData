import type { Page } from '@amable/api-types';

/** Ordering helpers of the courses pages: drag & drop moves and lists that must be loaded whole to be reordered. */

/**
 * New order after dropping `activeId` on `overId`: the dragged item takes the
 * slot of the target and the others keep their relative order. Unknown ids
 * or a drop on itself leave the order unchanged.
 */
export function moveItem(ids: readonly string[], activeId: string, overId: string): string[] {
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return [...ids];
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, activeId);
  return next;
}

/** True when the two lists hold the same ids in the same order. */
export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => b[index] === id);
}

/**
 * Follows `next_cursor` until the list ends or `max` items are loaded. A
 * reorder (`PUT …/order`) names every child and takes at most `max` ids, so
 * `complete: false` (more than `max` children) means the list cannot be
 * reordered from here.
 */
export async function collectPages<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
  max: number,
): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchPage(cursor);
    items.push(...page.data);
    if (page.next_cursor === null) return { items, complete: items.length <= max };
    if (items.length >= max) return { items, complete: false };
    cursor = page.next_cursor;
  }
}
