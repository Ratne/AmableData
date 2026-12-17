import type { Page } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import { collectPages, moveItem, sameOrder } from '../../src/features/courses/lib/order';

describe('moveItem', () => {
  const ids = ['a', 'b', 'c', 'd'];

  it('moves an item down to the slot of the target', () => {
    expect(moveItem(ids, 'a', 'c')).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(ids, 'b', 'd')).toEqual(['a', 'c', 'd', 'b']);
  });

  it('moves an item up to the slot of the target', () => {
    expect(moveItem(ids, 'd', 'a')).toEqual(['d', 'a', 'b', 'c']);
    expect(moveItem(ids, 'c', 'b')).toEqual(['a', 'c', 'b', 'd']);
  });

  it('keeps the order for a drop on itself or on an unknown id, without touching the input', () => {
    expect(moveItem(ids, 'b', 'b')).toEqual(ids);
    expect(moveItem(ids, 'x', 'a')).toEqual(ids);
    expect(moveItem(ids, 'a', 'x')).toEqual(ids);
    expect(ids).toEqual(['a', 'b', 'c', 'd']);
  });

  it('always returns every id once', () => {
    for (const from of ids)
      for (const to of ids) expect([...moveItem(ids, from, to)].sort()).toEqual(ids);
  });
});

describe('sameOrder', () => {
  it('compares ids and positions', () => {
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameOrder(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameOrder(['a'], ['a', 'b'])).toBe(false);
    expect(sameOrder([], [])).toBe(true);
  });
});

describe('collectPages', () => {
  const pages: Record<string, Page<number>> = {
    start: { data: [1, 2], next_cursor: 'c1' },
    c1: { data: [3, 4], next_cursor: 'c2' },
    c2: { data: [5], next_cursor: null },
  };
  const fetchPage = (seen: Array<string | undefined>) => async (cursor: string | undefined) => {
    seen.push(cursor);
    const page = pages[cursor ?? 'start'];
    if (page === undefined) throw new Error(`unexpected cursor ${String(cursor)}`);
    return page;
  };

  it('follows the cursors to the end', async () => {
    const seen: Array<string | undefined> = [];
    expect(await collectPages(fetchPage(seen), 500)).toEqual({
      items: [1, 2, 3, 4, 5],
      complete: true,
    });
    expect(seen).toEqual([undefined, 'c1', 'c2']);
  });

  it('stops at the maximum and says the list is incomplete', async () => {
    const seen: Array<string | undefined> = [];
    expect(await collectPages(fetchPage(seen), 4)).toEqual({
      items: [1, 2, 3, 4],
      complete: false,
    });
    expect(seen).toEqual([undefined, 'c1']);
  });

  it('is incomplete when the last page goes past the maximum', async () => {
    expect(await collectPages(fetchPage([]), 3)).toEqual({ items: [1, 2, 3, 4], complete: false });
    const seen: Array<string | undefined> = [];
    const last = async (cursor: string | undefined): Promise<Page<number>> => {
      seen.push(cursor);
      return cursor === undefined
        ? { data: [1, 2], next_cursor: 'c1' }
        : { data: [3, 4, 5], next_cursor: null };
    };
    expect(await collectPages(last, 4)).toEqual({ items: [1, 2, 3, 4, 5], complete: false });
    expect(seen).toEqual([undefined, 'c1']);
  });

  it('is complete when the last page reaches the maximum exactly', async () => {
    expect(await collectPages(fetchPage([]), 5)).toEqual({
      items: [1, 2, 3, 4, 5],
      complete: true,
    });
  });
});
