import { describe, expect, test } from 'vitest';
import { builderDocumentSchema, renderBuilderPage, sanitizeInlineHtml } from '../src';

const NEW_TAGS = ['del', 'ins', 'code', 'kbd', 'samp', 'var', 'q', 'cite', 'abbr', 'dfn', 'time'];

describe('inline html in titles', () => {
  test('keeps the semantic inline tags', () => {
    for (const t of NEW_TAGS) {
      expect(sanitizeInlineHtml(`a <${t}>b</${t}> c`)).toBe(`a <${t}>b</${t}> c`);
    }
    expect(sanitizeInlineHtml('long<wbr>word')).toBe('long<wbr/>word');
    expect(sanitizeInlineHtml('long<wbr></wbr>word')).toBe('long<wbr/>word');
  });

  test('keeps the title attribute, escaped and capped at 200 characters', () => {
    expect(sanitizeInlineHtml('<abbr title="For example">e.g.</abbr>')).toBe(
      '<abbr title="For example">e.g.</abbr>',
    );
    expect(sanitizeInlineHtml(`<abbr title='a"b<c&d'>x</abbr>`)).toBe(
      '<abbr title="a&quot;b&lt;c&amp;d">x</abbr>',
    );
    expect(sanitizeInlineHtml(`<span title="${'x'.repeat(300)}">y</span>`)).toBe(
      `<span title="${'x'.repeat(200)}">y</span>`,
    );
  });

  test('the title keeps the entities written by the author, like the text', () => {
    expect(sanitizeInlineHtml('<abbr title="R &amp; S &eacute;">x</abbr>')).toBe(
      '<abbr title="R &amp; S &eacute;">x</abbr>',
    );
  });

  test('the title cap counts characters, never splitting an emoji', () => {
    expect(sanitizeInlineHtml(`<abbr title="${'x'.repeat(199)}😀😀">y</abbr>`)).toBe(
      `<abbr title="${'x'.repeat(199)}😀">y</abbr>`,
    );
  });

  test('still neutralises everything else', () => {
    expect(sanitizeInlineHtml('<del onclick="x()">a</del>')).toBe('<del>a</del>');
    expect(sanitizeInlineHtml('<script>x</script>')).toBe('&lt;script&gt;x&lt;/script&gt;');
    expect(sanitizeInlineHtml('<a href="/x">y</a>')).toBe('&lt;a href="/x"&gt;y&lt;/a&gt;');
  });

  test('the heading widget renders them', () => {
    const { html } = renderBuilderPage(
      builderDocumentSchema.parse({
        editorKind: 'canvas',
        body: [
          { id: 'h', type: 'heading', settings: { title: 'Prezzo <del>99€</del> <ins>49€</ins>' } },
        ],
      }),
    );
    expect(html).toContain('<h2 class="b-heading">Prezzo <del>99€</del> <ins>49€</ins></h2>');
  });
});
