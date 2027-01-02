import { describe, expect, test } from 'vitest';
import { builderDocumentSchema, renderBuilderPage, type ElementNode } from '../src';

const node = (
  id: string,
  type: string,
  settings: Record<string, unknown> = {},
  children: ElementNode[] = [],
): ElementNode => ({ id, type, settings, styles: [], children, locked: false });

function render(n: ElementNode, editable = false): string {
  return renderBuilderPage(
    builderDocumentSchema.parse({ editorKind: 'canvas', body: [n] }),
    editable ? { mode: 'editor' } : {},
  ).html;
}

const card = (settings: Record<string, unknown>) =>
  node('c', 'container', settings, [
    node('h', 'heading', { title: 'Card' }),
    node('b', 'button', { text: 'Details', link: { url: '/other' } }),
  ]);

const overlay = (html: string) => html.match(/<a class="b-container__link"[^>]*><\/a>/)?.[0] ?? '';

describe('container link', () => {
  test('renders an empty link covering the container as its last child', () => {
    const html = render(
      card({ link: { url: 'https://example.com/x', target: '_blank' }, linkLabel: 'Go' }),
    );
    expect(html).toMatch(/<div class="b-el b-c b-widget-container [^"]*b-has-link"/);
    const a = overlay(html);
    expect(a).toContain('href="https://example.com/x"');
    expect(a).toContain('target="_blank"');
    expect(a).toContain('aria-label="Go"');
    // Last child of the card: it covers the content by tree order.
    expect(html).toMatch(
      /Details<\/span><\/a><\/div><a class="b-container__link"[^>]*><\/a><\/div>/,
    );
    // The inner button keeps its own link, not wrapped by another <a>.
    expect(html).toContain('<a class="b-btn b-btn--md" href="/other">');
    expect(html).toContain(
      '.b-container__link{position:absolute;inset:0;z-index:auto;border-radius:inherit}',
    );
    expect(html).toContain('.b-has-link{isolation:isolate}');
  });

  test('comes after the bottom shape divider', () => {
    const html = render(card({ link: '/x', _shapeBottomType: 'waves' }));
    expect(html).toMatch(
      /b-shape--bottom[^]*<\/div><a class="b-container__link" href="\/x"[^>]*><\/a><\/div>/,
    );
  });

  test('escapes href and label', () => {
    const html = render(
      card({ link: { url: 'https://x.it/?a="><b>' }, linkLabel: 'The "course" <b>' }),
    );
    const a = overlay(html);
    expect(a).toContain('href="https://x.it/?a=&quot;&gt;&lt;b&gt;"');
    expect(a).toContain('aria-label="The &quot;course&quot; &lt;b&gt;"');
  });

  test('falls back to the URL as accessible label', () => {
    expect(overlay(render(card({ link: '/pricing' })))).toBe(
      '<a class="b-container__link" href="/pricing" aria-label="/pricing"></a>',
    );
  });

  test('can open a popup instead of a link', () => {
    const a = overlay(render(card({ action: 'open_popup', popupId: 'pp1', linkLabel: 'Contact' })));
    expect(a).toContain('href="#"');
    expect(a).toContain('data-b-open-popup="pp1"');
    expect(a).toContain('aria-label="Contact"');
  });

  test('open_popup without a popup falls back to the link, like the button', () => {
    const html = render(card({ action: 'open_popup', popupId: '', link: '/page' }));
    expect(overlay(html)).toMatch(/^<a class="b-container__link" href="\/page"/);
    expect(overlay(html)).not.toContain('data-b-open-popup');
  });

  test('no link, no overlay', () => {
    for (const settings of [
      {},
      { link: { url: '' } },
      { link: 'javascript:alert(1)' },
      { action: 'open_popup' },
    ]) {
      const html = render(card(settings));
      expect(html).not.toContain('class="b-container__link"');
      expect(html).not.toMatch(/class="[^"]*b-has-link/);
    }
  });

  test('the editor canvas gets no overlay (it would block selecting the children)', () => {
    const html = render(card({ link: { url: 'https://example.com' } }), true);
    expect(html).not.toContain('class="b-container__link"');
    expect(html).not.toMatch(/class="[^"]*b-has-link/);
    expect(html).toContain('data-b-id="h"');
  });

  test('nested linked cards each keep their own link', () => {
    const inner = node('in', 'container', { link: '#inner' }, [
      node('t', 'heading', { title: 'Inner' }),
    ]);
    const html = render(node('out', 'container', { link: '#outer' }, [inner]));
    expect(html).toMatch(
      /<div class="b-el b-in [^"]*b-has-link">[^]*?Inner[^]*?<a class="b-container__link" href="#inner"[^>]*><\/a><\/div><a class="b-container__link" href="#outer"[^>]*><\/a><\/div>/,
    );
    expect(html.match(/class="b-container__link"/g)).toHaveLength(2);
  });

  test('embeds and wrappers with their own stacking context stay above the link', () => {
    const html = renderBuilderPage(
      builderDocumentSchema.parse({
        editorKind: 'canvas',
        body: [node('c', 'container', { link: '/x' }, [node('f', 'form', { formId: 'frm1' })])],
      }),
      { tenantSlug: 'acme' },
    ).html;
    // The form renders in a shadow root page CSS cannot reach: its host is lifted.
    expect(html).toMatch(
      /<div data-amable-form="frm1"[^>]*><\/div><\/div><a class="b-container__link" href="\/x"[^>]*><\/a><\/div>/,
    );
    const lift =
      'a,button,input,select,textarea,label,summary,iframe,video,audio,[data-b-open-popup],.b-has-link,[data-amable-form],[data-amable-booking],[data-amable-checkout],[data-amable-offer],[data-amable-purchase],[data-amable-video],[data-amable-video-gallery]';
    expect(html).toContain(`:where(.b-has-link) :where(${lift}){position:relative;z-index:1}`);
    // A wrapper holding them (opacity, isolation, z-index...) is lifted too,
    // but lets clicks on the rest of it through to the link.
    expect(html).toContain(
      `:where(.b-has-link) :where(:has(${lift})){position:relative;z-index:1;pointer-events:none}`,
    );
    expect(html).toContain(`:where(.b-has-link) :where(${lift}){pointer-events:auto}`);
    // A background video never takes the click.
    expect(html).toContain('.b-has-link .b-bgvideo video{pointer-events:none}');
  });

  test('other widgets ignore container link settings', () => {
    const html = render(
      node('t', 'heading', { title: 'Hi', linkLabel: 'x', action: 'open_popup', popupId: 'p' }),
    );
    expect(html).not.toContain('class="b-container__link"');
    expect(html).not.toMatch(/class="[^"]*b-has-link/);
  });
});
