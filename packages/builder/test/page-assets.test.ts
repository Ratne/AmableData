import { describe, expect, it } from 'vitest';
import { googleFamilies, ownFontCss, renderBuilderPage, type PageFonts } from '../src';

const face = (file: string) =>
  `/* latin */\n@font-face {\n  font-family: 'Inter';\n  font-weight: 400;\n  font-display: swap;\n  src: url(${file}) format('woff2');\n  unicode-range: U+0000-00FF;\n}\n`;
const FILE = '/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2';
const doc = {
  editorKind: 'canvas',
  body: [
    {
      id: 'h',
      type: 'heading',
      settings: { title: 'x' },
      styles: [
        { breakpoint: 'desktop', state: 'normal', props: { fontFamily: 'playfair display' } },
      ],
      children: [],
      locked: false,
    },
  ],
  tokens: { fontHeading: 'Inter', fontBody: 'inter' },
} as never;

describe('fonts from the site itself', () => {
  it('rewrites the files of the stylesheet Google sends', () => {
    expect(ownFontCss(face(`https://fonts.gstatic.com${FILE}`))).toBe(
      `@font-face { font-family: 'Inter'; font-weight: 400; font-display: swap; src: url(/m/_fonts${FILE}) format('woff2'); unicode-range: U+0000-00FF; }`,
    );
  });

  it('refuses anything else', () => {
    const good = `https://fonts.gstatic.com${FILE}`;
    for (const css of [
      '',
      '<html>',
      face('https://evil.test/s/inter/v20/a.woff2'),
      face(`https://fonts.gstatic.com.evil.test${FILE}`),
      face('https://fonts.gstatic.com/s/inter/v20/a.ttf'),
      face('https://fonts.gstatic.com/l/font?kit=abc'),
      face(FILE),
      `${face(good)}</style><script>`,
      `@import url(${good});${face(good)}`,
    ]) {
      expect(ownFontCss(css), css).toBeNull();
    }
  });

  it('puts the known families in the page and keeps the link of the others', () => {
    expect(googleFamilies(doc)).toEqual(['Inter', 'Playfair Display']);
    const html = (fonts?: PageFonts) =>
      renderBuilderPage(doc, fonts === undefined ? {} : { fonts }).html;
    const all = html({ Inter: '@font-face{a}', 'Playfair Display': '' });
    expect(all).toContain('<style data-b-fonts>@font-face{a}</style>');
    expect(all).not.toContain('fonts.g');
    const some = html({ Inter: '@font-face{a}' });
    expect(some).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;500;600;700&amp;display=swap"/>',
    );
    expect(some).not.toContain('family=Inter');
    expect(html().match(/rel="stylesheet"/g)).toHaveLength(2);
    expect(html()).not.toContain('data-b-fonts');
  });

  it('asks for no fonts for author HTML', () => {
    expect(
      googleFamilies({ editorKind: 'html', html: '<p style="fontFamily:Inter">' } as never),
    ).toEqual([]);
  });
});

describe('forms on the live page', () => {
  const form = (id: string, formId: string) => ({
    id,
    type: 'form',
    settings: { formId },
    styles: [],
    children: [],
    locked: false,
  });
  const page = {
    editorKind: 'canvas',
    tokens: {},
    body: [form('a', 'f1'), form('b', 'f1'), form('c', 'f"2')],
  } as never;

  it('asks for each configuration once, together with the versioned script', () => {
    const { html } = renderBuilderPage(page, {
      tenantSlug: 'acme',
      scriptVersions: { forms: 'abc' },
    });
    expect(html.match(/<link rel="preload"[^>]*>/g)).toEqual([
      '<link rel="preload" as="fetch" href="/f/acme/f1/config" crossorigin/>',
      '<link rel="preload" as="fetch" href="/f/acme/f%222/config" crossorigin/>',
    ]);
    expect(html).toContain('<script async src="/forms.js?v=abc"></script>');
  });

  it('does not in previews and in the editor', () => {
    for (const options of [{ preview: true }, { mode: 'editor' as const }]) {
      expect(renderBuilderPage(page, { tenantSlug: 'acme', ...options }).html).not.toContain(
        'rel="preload"',
      );
    }
    expect(renderBuilderPage(page, { tenantSlug: 'acme' }).html).toContain('src="/forms.js"');
  });
});
