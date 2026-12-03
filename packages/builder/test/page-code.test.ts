import { describe, expect, it } from 'vitest';
import {
  builderDocumentSchema,
  builderPageCsp,
  lintBuilderDocument,
  renderBuilderPage,
  type FolderCode,
} from '../src';

const folders: FolderCode[] = [
  {
    css: '.brand{color:red',
    head: '<script>root()</script>',
    footer: '<script>rootEnd()</script>',
  },
  { css: '.promo{color:blue}', head: '<script>sub()</script>', footer: '' },
];
const doc = builderDocumentSchema.parse({
  body: [{ id: 't', type: 'heading', settings: { title: 'Hi' } }],
  customCss: '.page{color:green}',
  headHtml: '<script>page()</script>',
  footerHtml: '<script>pageEnd()</script>',
});
const html = (value: string) => ({ editorKind: 'html' as const, html: value });

describe('page and folder code on canvas pages', () => {
  it('adds folder code root first, then the page code, in head and footer', () => {
    const out = renderBuilderPage(doc, { folderCode: folders });
    const order = [
      '<style data-b-style>.brand{color:red</style>',
      '<style data-b-style>.promo{color:blue}</style>',
      '<style data-b-style>.page{color:green}</style>',
      'root()',
      'sub()',
      'page()',
      '</head>',
      'rootEnd()',
      'pageEnd()',
      '</body>',
    ].map((part) => out.html.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(out.hasRawHtml).toBe(true);
    const csp = builderPageCsp(out, []);
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https:");
    expect(csp).toContain("style-src 'self' 'unsafe-inline' https:;");
    expect(csp).toContain("connect-src 'self' https: wss:");
  });

  it('keeps the strict CSP when there is only CSS', () => {
    const out = renderBuilderPage(
      { ...doc, headHtml: ' ', footerHtml: '' },
      { folderCode: [{ css: '.a{}</style><script>x()</script>', head: '', footer: '' }] },
    );
    expect(out.hasRawHtml).toBe(false);
    expect(out.html).not.toContain('<script>x()');
    expect(builderPageCsp(out, ['abc'])).toContain("script-src 'self' 'sha256-abc'");
  });

  it.each([{ mode: 'editor' as const }, { preview: true }])(
    'shows the CSS but never runs the scripts with %o',
    (options) => {
      const out = renderBuilderPage(doc, { ...options, folderCode: folders });
      expect(out.html).toContain('.promo{color:blue}');
      for (const script of ['root()', 'page()', 'pageEnd()', 'rootEnd()'])
        expect(out.html).not.toContain(script);
      expect(out.hasRawHtml).toBe(false);
    },
  );

  it('does not loosen the CSP of pages that only have an html widget', () => {
    const widget = builderDocumentSchema.parse({
      body: [{ id: 'w', type: 'html', settings: { html: '<b>x</b>' } }],
    });
    const csp = builderPageCsp(
      renderBuilderPage(widget, { folderCode: [{ css: '.a{}', head: '', footer: '' }] }),
      [],
    );
    expect(csp).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;");
    expect(csp).not.toContain('wss:');
  });

  it('reports page scripts as raw HTML to the author tools', () => {
    expect(lintBuilderDocument(doc).stats.has_raw_html).toBe(true);
    expect(lintBuilderDocument({ ...doc, headHtml: '', footerHtml: '' }).stats.has_raw_html).toBe(
      false,
    );
  });
});

describe('folder code on raw HTML pages', () => {
  const render = (source: string, preview = false) =>
    renderBuilderPage(html(source), { folderCode: folders.slice(1), preview }).html;
  const css = '<style data-b-style>.promo{color:blue}</style>';

  it('goes before </head>, ignoring one written in a comment or a script', () => {
    expect(
      render(
        '<!doctype html><html><head><!-- </head> --><script>"</head>"</script></head><body>x</body></html>',
      ),
    ).toBe(
      `<!doctype html><html><head><!-- </head> --><script>"</head>"</script>${css}\n<script>sub()</script>\n</head><body>x</body></html>`,
    );
  });

  it('stays after the doctype when the page has no head', () => {
    expect(render('<!doctype html><p>x</p>')).toBe(
      `<!doctype html>${css}\n<script>sub()</script>\n<p>x</p>`,
    );
    expect(render('<p>x</p>', true)).toBe(`${css}\n<p>x</p>`);
  });

  it('stays fast on a large page full of unclosed comments', () => {
    const start = Date.now();
    render('<!--'.repeat(300_000));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
