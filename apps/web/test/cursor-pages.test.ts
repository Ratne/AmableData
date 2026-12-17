// @vitest-environment jsdom
import { loadCatalog } from '@amable/i18n/client';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CursorPager } from '../src/components/feature-kit';
import { I18nProvider } from '../src/i18n';
import { pageRange, useCursorPages, useLeaveEmptyPage } from '../src/lib/cursor-pages';

/**
 * Numbered pages of the admin lists (courses, as in the CRM lists): the range
 * "da–a di totale", previous / next on the keyset cursors, back to the first
 * page when the filters change, back one page when the page shown empties.
 */

const SIZE = 3;
let container: HTMLElement;
let root: Root;

/** A list paged by offset cursors over `rows`, like the server pages with `include_total`. */
function List({
  rows,
  filter,
  loading = false,
}: {
  rows: readonly string[];
  filter: string;
  loading?: boolean;
}) {
  const pages = useCursorPages(filter);
  const start = pages.cursor === undefined ? 0 : Number(pages.cursor);
  const data = {
    data: rows.slice(start, start + SIZE),
    next_cursor: start + SIZE < rows.length ? String(start + SIZE) : null,
    total: rows.length,
  };
  useLeaveEmptyPage(pages, { data, isPlaceholderData: false });
  return createElement(
    'div',
    null,
    createElement('ul', null, ...data.data.map((row) => createElement('li', { key: row }, row))),
    createElement(CursorPager, { pages, size: SIZE, data, loading }),
  );
}

const draw = (rows: readonly string[], filter = 'all', loading = false) =>
  flushSync(() =>
    root.render(createElement(I18nProvider, null, createElement(List, { rows, filter, loading }))),
  );
const range = () => container.querySelector('[aria-live="polite"]')?.textContent ?? '';
const shown = () => [...container.querySelectorAll('li')].map((li) => li.textContent);
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
async function click(label: string) {
  flushSync(() => button(label).click());
  await new Promise((resolve) => setTimeout(resolve, 0));
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  vi.stubGlobal('navigator', { language: 'it-IT', languages: ['it-IT'], userAgent: 'test' });
  await loadCatalog('it');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('numbered pages of a list', () => {
  it('computes the range of a page, 0–0 when it is empty', () => {
    expect(pageRange(0, 50, 50)).toEqual({ from: 1, to: 50 });
    expect(pageRange(1, 50, 5)).toEqual({ from: 51, to: 55 });
    expect(pageRange(0, 50, 0)).toEqual({ from: 0, to: 0 });
  });

  it('moves page by page with the real total and stops at both ends', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    draw(rows);
    expect(range()).toBe('1–3 di 7');
    expect(button('Pagina precedente').disabled).toBe(true);
    await click('Pagina successiva');
    expect([range(), shown()]).toEqual(['4–6 di 7', ['d', 'e', 'f']]);
    await click('Pagina successiva');
    expect([range(), shown()]).toEqual(['7–7 di 7', ['g']]);
    expect(button('Pagina successiva').disabled).toBe(true);
    await click('Pagina precedente');
    expect(range()).toBe('4–6 di 7');
    // A list that fills its pages exactly has no empty page after the last one.
    draw(rows.slice(0, 6));
    expect(range()).toBe('4–6 di 6');
    expect(button('Pagina successiva').disabled).toBe(true);
  });

  it('starts again from the first page when the filters change', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'];
    draw(rows);
    await click('Pagina successiva');
    expect(range()).toBe('4–5 di 5');
    draw(rows, 'q=x');
    expect([range(), shown()]).toEqual(['1–3 di 5', ['a', 'b', 'c']]);
    // Back to the earlier filters (a search cleared, a filter switched back): first page, as in the CRM.
    draw(rows);
    expect([range(), shown()]).toEqual(['1–3 di 5', ['a', 'b', 'c']]);
    await click('Pagina successiva');
    expect(range()).toBe('4–5 di 5');
  });

  it('disables previous and next while the page asked loads, so a second click cannot repeat a cursor', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    draw(rows);
    await click('Pagina successiva');
    // The next page loads: the page before it still shows with its own cursors.
    draw(rows, 'all', true);
    expect([button('Pagina precedente').disabled, button('Pagina successiva').disabled]).toEqual([
      true,
      true,
    ]);
    draw(rows);
    expect([button('Pagina precedente').disabled, button('Pagina successiva').disabled]).toEqual([
      false,
      false,
    ]);
  });

  it('goes back one page when every row of the page shown was deleted', async () => {
    draw(['a', 'b', 'c', 'd']);
    await click('Pagina successiva');
    expect(range()).toBe('4–4 di 4');
    draw(['a', 'b', 'c']);
    await settle();
    expect([range(), shown()]).toEqual(['1–3 di 3', ['a', 'b', 'c']]);
    draw([]);
    await settle();
    expect(range()).toBe('0–0 di 0');
  });
});
