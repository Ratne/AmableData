import { useEffect, useState } from 'react';

/**
 * Numbered pages of a keyset (cursor) list, as in the CRM lists: the cursors
 * of the pages seen so far, back to the first page whenever the filters
 * (`resetKey`) change.
 */

export interface CursorPages {
  /** 0 for the first page. */
  readonly page: number;
  /** Cursor of the page shown (undefined on the first). */
  readonly cursor: string | undefined;
  readonly next: (cursor: string) => void;
  readonly previous: () => void;
}

/** "From–to" of a page of `size` rows showing `count` rows (0–0 when empty). */
export function pageRange(page: number, size: number, count: number): { from: number; to: number } {
  return { from: page * size + (count > 0 ? 1 : 0), to: page * size + count };
}

export function useCursorPages(resetKey: string): CursorPages {
  const [state, setState] = useState<{ key: string; cursors: Array<string | undefined> }>({
    key: resetKey,
    cursors: [undefined],
  });
  // Stored, not only derived: back on earlier filters (a search cleared) it is still the first page.
  // State adjusted during render, React's pattern for state that follows a prop.
  if (state.key !== resetKey) setState({ key: resetKey, cursors: [undefined] });
  const cursors = state.key === resetKey ? state.cursors : [undefined];
  const page = cursors.length - 1;
  return {
    page,
    cursor: cursors[page],
    next: (cursor) => setState({ key: resetKey, cursors: [...cursors, cursor] }),
    previous: () =>
      setState({ key: resetKey, cursors: page === 0 ? cursors : cursors.slice(0, -1) }),
  };
}

/**
 * A page left empty after the first one (its rows were deleted meanwhile)
 * goes back one page. `query`: the page read for the current cursor (while
 * it loads, the previous page shown in its place does not count).
 */
export function useLeaveEmptyPage(
  pages: CursorPages,
  query: {
    readonly data?: { readonly data: readonly unknown[] };
    readonly isPlaceholderData: boolean;
  },
): void {
  const shown = query.isPlaceholderData ? undefined : query.data?.data.length;
  // Only when the page or its rows change.
  useEffect(() => {
    if (shown === 0 && pages.page > 0) pages.previous();
  }, [shown, pages.page]);
}
