import { describe, expect, test } from 'vitest';
import {
  builderDocumentSchema,
  collectPageMenu,
  createNode,
  listAnchors,
  renderBuilderPage,
  type ElementNode,
} from '../src';

const el = (
  id: string,
  type: string,
  settings: Record<string, unknown> = {},
  children: ElementNode[] = [],
): ElementNode =>
  ({ id, type, settings, styles: [], children, locked: false }) as unknown as ElementNode;
const section = (
  id: string,
  label?: string,
  extra: Record<string, unknown> = {},
  children: ElementNode[] = [],
) =>
  el(
    id,
    'container',
    { ...(label !== undefined ? { _menuShow: 'yes', _menuLabel: label } : {}), ...extra },
    children,
  );

function render(body: ElementNode[], editable = false): string {
  return renderBuilderPage(
    builderDocumentSchema.parse({ editorKind: 'canvas', body }),
    editable ? { mode: 'editor' } : {},
  ).html;
}

describe('page menu sections', () => {
  test('lists the flagged sections in page order with ids from their labels', () => {
    const body = [
      section('a', 'Cosa imparerai'),
      section('x', undefined, {}, [section('b', 'Perché è gratis?')]),
      section('c', undefined),
      section('d', 'FAQ', { _cssId: 'domande' }),
    ];
    expect(collectPageMenu(body).map(({ id, label }) => [id, label])).toEqual([
      ['cosa-imparerai', 'Cosa imparerai'],
      ['perche-e-gratis', 'Perché è gratis?'],
      ['domande', 'FAQ'],
    ]);
  });

  test('generated ids never clash with existing ids or each other', () => {
    const body = [
      el('an', 'anchor', { anchorId: 'storie' }),
      el('c0', 'container', { _cssId: 'storie-2' }),
      section('a', 'Storie'),
      section('b', 'Storie'),
      section('c', ''),
    ];
    expect(collectPageMenu(body).map((m) => m.id)).toEqual(['storie-3', 'storie-4', 'section']);
  });

  test('skips popups and switched-off sections', () => {
    const body = [
      section('a', 'Uno', { _menuShow: '' }),
      el('p', 'popup', {}, [section('b', 'Nel popup')]),
    ];
    expect(collectPageMenu(body)).toEqual([]);
  });

  test("the editor's link picker offers the menu sections", () => {
    expect(listAnchors([section('a', 'Il docente')])).toContainEqual({
      id: 'il-docente',
      label: 'Section "Il docente" (page menu)',
    });
  });
});

describe('page menu render', () => {
  const body = () => [
    el('m', 'page-menu', { ctaText: 'Riserva', ctaLink: '#iscriviti' }),
    section('a', 'Cosa imparerai'),
    section('b', 'FAQ', { _cssId: 'faq-custom' }),
    el('c', 'container', {}),
  ];

  test('links point at the ids the sections get', () => {
    const html = render(body());
    expect(html).toContain('<a class="b-pmenu__item" href="#cosa-imparerai">Cosa imparerai</a>');
    expect(html).toContain('<a class="b-pmenu__item" href="#faq-custom">FAQ</a>');
    expect(html).toMatch(/<div class="[^"]*b-a[ "][^"]*" id="cosa-imparerai"/);
    expect(html).toMatch(/<div class="[^"]*b-b[ "][^"]*" id="faq-custom"/);
    expect(html).not.toMatch(/<div class="[^"]*b-c[ "][^"]*" id=/);
    expect(html).toContain('class="b-pmenu__cta" href="#iscriviti"');
  });

  test('the menu follows renames and reordering', () => {
    const b = body();
    b[1]!.settings._menuLabel = 'Programma';
    const html = render([b[0]!, b[2]!, b[1]!]);
    expect(html.indexOf('href="#faq-custom"')).toBeLessThan(html.indexOf('href="#programma"'));
    expect(html).toContain('id="programma"');
  });

  test('an empty menu explains itself only in the editor', () => {
    expect(render([el('m', 'page-menu')], true)).toContain(`class="b-pmenu__empty"`);
    expect(render([el('m', 'page-menu')])).not.toContain(`class="b-pmenu__empty"`);
  });

  test('labels are escaped', () => {
    const html = render([el('m', 'page-menu'), section('a', '<img src=x onerror=alert(1)>')]);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('sections stop below the sticky menu when jumped to', () => {
    const html = render(body());
    expect(html).toContain('.b-el[id]{scroll-margin-top:calc(var(--b-sticky-h,0px) + 16px)}');
    expect(html).toContain(
      '.b-anchor{display:block;height:0;scroll-margin-top:max(80px,calc(var(--b-sticky-h,0px) + 16px))}',
    );
  });

  test('the widget from the catalog is born sticky at the top of the whole page', () => {
    const html = render([createNode('page-menu')]);
    expect(html).toMatch(/b-widget-page-menu[^>]*data-b-sticky="top"/);
  });

  test('a bottom bar is marked as bottom, so it never counts as the top menu', () => {
    const bar = {
      ...el('bar', 'container'),
      styles: [{ breakpoint: 'desktop', state: 'normal', props: { _sticky: 'bottom' } }],
    } as ElementNode;
    expect(render([bar])).toMatch(/b-bar[^>]*data-b-sticky="bottom"/);
  });

  test('rendering does not change the document', () => {
    const b = body();
    const before = JSON.stringify(b);
    render(b);
    expect(JSON.stringify(b)).toBe(before);
  });

  test('"top" stays free for back-to-top links', () => {
    expect(collectPageMenu([section('a', 'Top')])[0]!.id).toBe('top-2');
  });
});
