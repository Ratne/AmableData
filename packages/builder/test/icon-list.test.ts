import { describe, expect, it } from 'vitest';
import { WIDGETS, buildNodeCss, renderWidgetInner, type ElementNode } from '../src/index';

const list = (it: Record<string, unknown>) =>
  renderWidgetInner('icon-list', { items: [{ text: 'Item', ...it }] });

describe('icon-list', () => {
  it('renders text only when the icon is empty or "none"', () => {
    for (const icon of [undefined, '', '  ', 'none', 'None', ' none ']) {
      const html = list({ icon });
      expect(html).not.toContain('b-iconlist__icon');
      expect(html).toContain('<span class="b-iconlist__text">Item</span>');
    }
  });

  it('shows a chosen icon or an uploaded image', () => {
    expect(list({ icon: 'check' })).toMatch(/b-iconlist__icon"><svg/);
    expect(list({ icon: 'none', image: '/_media/a.png' })).toContain('<img src="/_media/a.png"');
  });

  it('starts new rows with the check icon', () => {
    const rep = WIDGETS['icon-list']!.sections.flatMap((s) => s.controls).find(
      (c) => c.key === 'items',
    );
    expect(rep?.fields?.find((f) => f.key === 'icon')?.default).toBe('check');
  });

  it('sets align-items on the item and its link for the icon position', () => {
    const node = {
      id: 'l',
      type: 'icon-list',
      settings: {},
      styles: [{ breakpoint: 'desktop', state: 'normal', props: { iconAlign: 'flex-end' } }],
      children: [],
      locked: false,
    } as unknown as ElementNode;
    expect(buildNodeCss(node)).toMatch(
      /\.b-l \.b-iconlist__item, \.b-l \.b-iconlist__item a\{align-items: ?flex-end\}/,
    );
  });

  const css = (props: Record<string, unknown>) =>
    buildNodeCss({
      id: 'l',
      type: 'icon-list',
      settings: {},
      styles: [{ breakpoint: 'desktop', state: 'normal', props }],
      children: [],
      locked: false,
    } as unknown as ElementNode);

  it('text alignment centers the item and its text, links included', () => {
    expect(css({ textAlign: 'center' })).toMatch(
      /\.b-l \.b-iconlist__item, \.b-l \.b-iconlist__item a\{justify-content: ?center; ?text-align: ?center\}/,
    );
  });

  it('icon spacing sets the gap between icon and text, links included', () => {
    expect(css({ iconGap: { size: 20, unit: 'px' } })).toMatch(
      /\.b-l \.b-iconlist__item, \.b-l \.b-iconlist__item a\{gap: ?20px\}/,
    );
  });
});
