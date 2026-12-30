import { describe, expect, it } from 'vitest';
import {
  BUILDER_LABELS_ES,
  BUILDER_LABELS_IT,
  WIDGET_LIST,
  applyCanvasOp,
  builderDocumentSchema,
  builderLabel,
  builderPageCsp,
  createNode,
  emptyBuilderDocument,
  renderBuilderPage,
  sanitizeBuilderDocument,
  validateBuilderDocument,
  utf8Bytes,
  validatePageDocument,
  type BuilderDocument,
  type ElementNode,
} from '../src/index';

function node(
  id: string,
  type: string,
  settings: Record<string, unknown> = {},
  children: ElementNode[] = [],
): ElementNode {
  return { id, type, settings, styles: [], children, locked: false };
}

function doc(body: ElementNode[]): BuilderDocument {
  return builderDocumentSchema.parse({ editorKind: 'canvas', body });
}

describe('builder schema', () => {
  it('fills defaults (tokens included) on a minimal document', () => {
    const d = builderDocumentSchema.parse({ body: [{ id: 'a', type: 'container' }] });
    expect(d.tokens.primary).toBe('#2563eb');
    expect(d.body[0]).toMatchObject({ settings: {}, styles: [], children: [], locked: false });
  });

  it('accepts the empty document and every catalog widget', () => {
    const body = WIDGET_LIST.map((w) => createNode(w.type));
    expect(validateBuilderDocument(emptyBuilderDocument()).ok).toBe(true);
    expect(validateBuilderDocument({ editorKind: 'canvas', body }).ok).toBe(true);
  });

  it('rejects malformed documents', () => {
    expect(validateBuilderDocument({ editorKind: 'sections' }).ok).toBe(false);
    expect(validateBuilderDocument({ body: [{ type: 'heading' }] }).ok).toBe(false);
    const unknown = validateBuilderDocument({ body: [{ id: 'x', type: 'nope' }] });
    expect(unknown.ok ? [] : unknown.issues.map((i) => i.message)).toEqual([
      'unknown widget type "nope"',
    ]);
    const dup = validateBuilderDocument({
      body: [
        { id: 'x', type: 'spacer' },
        { id: 'x', type: 'spacer' },
      ],
    });
    expect(dup.ok).toBe(false);
    const leafChildren = validateBuilderDocument({
      body: [{ id: 'h', type: 'heading', children: [{ id: 'c', type: 'spacer' }] }],
    });
    expect(leafChildren.ok).toBe(false);
  });

  it('applies canvas ops', () => {
    const d = doc([node('root', 'container')]);
    const next = applyCanvasOp(d, {
      kind: 'insert_node',
      node: node('h', 'heading', { title: 'Hi' }),
      parentId: 'root',
      index: 0,
    });
    expect(next.body[0]?.children.map((c) => c.id)).toEqual(['h']);
    expect(
      applyCanvasOp(next, {
        kind: 'insert_node',
        node: node('h', 'heading'),
        parentId: null,
        index: 0,
      }),
    ).toBe(next);
  });

  it('sanitizes rich text, including repeater rows', () => {
    const d = doc([
      node('t', 'text', { editor: '<p>ok</p><script>x</script>' }),
      node('tabs', 'tabs', { items: [{ title: 'A', content: '<img onerror=x>' }] }),
    ]);
    const clean = sanitizeBuilderDocument(d, (html) =>
      html.replace(/<script>.*?<\/script>|<img[^>]*>/g, ''),
    );
    expect(clean.body[0]?.settings.editor).toBe('<p>ok</p>');
    expect(clean.body[1]?.settings.items).toEqual([{ title: 'A', content: '' }]);
  });

  it('sanitizes the rich descriptions of icon box, image box, testimonial and alert', () => {
    const evil = 'ciao<script>x</script>';
    const d = doc([
      node('ib', 'icon-box', { description: evil }),
      node('xb', 'image-box', { description: evil }),
      node('ts', 'testimonial', { content: evil }),
      node('al', 'alert', { description: evil }),
    ]);
    const clean = sanitizeBuilderDocument(d, (html) => html.replace(/<script>.*?<\/script>/g, ''));
    expect(clean.body.map((n) => n.settings.description ?? n.settings.content)).toEqual([
      'ciao',
      'ciao',
      'ciao',
      'ciao',
    ]);
  });

  it('emits one Google Fonts <link> per family so a dead family cannot break the others', () => {
    const d = builderDocumentSchema.parse({
      editorKind: 'canvas',
      tokens: { fontHeading: 'Impact', fontBody: 'Inter' },
      body: [],
    });
    const { html } = renderBuilderPage(d, {});
    // Both families requested, each in its own stylesheet (no combined URL:
    // the css2 API fails the WHOLE combined request when one family is gone).
    expect(html).toContain('family=Impact:wght@400;500;600;700&amp;display=swap');
    expect(html).toContain('family=Inter:wght@400;500;600;700&amp;display=swap');
    expect(html).not.toMatch(/family=[^"]*&amp;family=/);
    expect(html.match(/fonts\.googleapis\.com\/css2/g)).toHaveLength(2);
  });

  it('renders the rich descriptions as HTML', () => {
    const d = doc([
      node('ib', 'icon-box', { title: 'T', description: '<p>riga <strong>bold</strong></p>' }),
      node('al', 'alert', { title: 'A', description: 'testo <em>corsivo</em>' }),
    ]);
    const { html } = renderBuilderPage(d, {});
    expect(html).toContain('<div class="b-iconbox__desc"><p>riga <strong>bold</strong></p></div>');
    expect(html).toContain('<div class="b-alert__desc">testo <em>corsivo</em></div>');
  });

  it('ships an Italian dictionary keyed by the English labels', () => {
    expect(builderLabel('Heading', 'it')).toBe('Titolo');
    expect(builderLabel('Heading', 'en')).toBe('Heading');
    expect(builderLabel('Padding', 'it')).toBe('Padding');
    expect(Object.keys(BUILDER_LABELS_IT).length).toBeGreaterThan(200);
  });

  it('ships a Spanish dictionary with every Italian key', () => {
    expect(builderLabel('Heading', 'es')).toBe('Título');
    expect(builderLabel('Post-purchase offer', 'es')).toBe('Oferta de checkout');
    expect(builderLabel('Padding', 'es')).toBe('Padding');
    expect(Object.keys(BUILDER_LABELS_IT).filter((key) => !BUILDER_LABELS_ES[key])).toEqual([]);
  });
});

describe('builder render', () => {
  const page = doc([
    node('root', 'container', { htmlTag: 'section' }, [
      node('h1', 'heading', {
        title: 'Hello <strong>world</strong><script>bad()</script>',
        htmlTag: 'h1',
      }),
      node('btn', 'button', { text: 'Go', link: { url: 'javascript:alert(1)' } }),
      node('img', 'image', { image: { url: 'http://localhost:8788/m/acme/01HX.png' }, alt: 'Pic' }),
      node('f', 'form', { formId: '01FORM' }),
      node('f2', 'form', { formId: '01FORM2' }),
      node('b', 'booking', { eventSlug: 'intro-call' }),
    ]),
  ]);

  it('renders the public page with native embeds, meta and tracker', () => {
    const out = renderBuilderPage(page, {
      tenantSlug: 'acme',
      pageId: '01PAGE',
      mediaBaseUrl: '/m/acme/',
      trackerSiteId: 'site_1',
      meta: {
        title: 'Acme',
        description: 'Desc',
        canonical: 'https://acme.test/x',
        ogImage: 'https://acme.test/og.png',
        lang: 'it',
      },
    });
    const { html } = out;
    expect(html).toContain('<html lang="it">');
    expect(html).toContain('<title>Acme</title>');
    expect(html).toContain('<link rel="canonical" href="https://acme.test/x"/>');
    expect(html).toContain('<meta property="og:image" content="https://acme.test/og.png"/>');
    expect(html).toContain('<meta name="amable-page-id" content="01PAGE"/>');
    expect(html).toContain(
      '<div data-amable-form="01FORM" data-amable-tenant="acme" data-amable-page="01PAGE"></div>',
    );
    expect(html).toContain(
      '<div data-amable-booking="intro-call" data-amable-tenant="acme" data-amable-page="01PAGE"></div>',
    );
    expect(html.match(/src="\/forms\.js"/g)).toHaveLength(1);
    expect(html.match(/src="\/booking\.js"/g)).toHaveLength(1);
    expect(html).toContain('<script defer data-site="site_1" src="/s.js"></script>');
    expect(html).toContain('src="/m/acme/01HX.png"');
    expect(html).toContain('Hello <strong>world</strong>&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).not.toContain('javascript:');
    expect(out.embeds.sort()).toEqual(['booking', 'forms']);
    expect(out.inlineScripts).toHaveLength(2);
    expect(out.hasRawHtml).toBe(false);
    const start = html.indexOf('<body>');
    const body = html.slice(start, html.indexOf('<script>', start));
    expect(body).toMatchSnapshot();
  });

  it('renders placeholders and no tracker in editor mode', () => {
    const { html, embeds } = renderBuilderPage(page, {
      mode: 'editor',
      tenantSlug: 'acme',
      trackerSiteId: 'site_1',
    });
    expect(html).toContain('data-b-embed-ph="form"');
    expect(html).toContain('data-b-embed-ph="booking"');
    expect(html).not.toContain('data-amable-form=');
    expect(html).not.toContain('/s.js');
    expect(embeds).toEqual([]);
  });

  it('keeps style content inside the <style> element', () => {
    const evil = doc([
      {
        ...node('x', 'heading'),
        styles: [
          {
            breakpoint: 'desktop',
            state: 'normal',
            props: { color: 'red}</style><script>alert(1)</script>' },
          },
        ],
      },
    ]);
    const { html } = renderBuilderPage(evil);
    expect(html).not.toContain('</style><script>alert(1)');
  });

  it('builds a hash-based CSP unless the page has author HTML', () => {
    const strict = renderBuilderPage(page, {});
    expect(builderPageCsp(strict, ['abc'])).toContain("script-src 'self' 'sha256-abc'");
    const raw = renderBuilderPage(doc([node('h', 'html', { html: '<b>x</b>' })]), {});
    expect(raw.hasRawHtml).toBe(true);
    expect(builderPageCsp(raw, [])).toContain("'unsafe-inline' https:");
    expect(builderPageCsp(strict, [])).not.toContain('stripe');
  });

  it('publishes the seats and purchase summary blocks hidden, without the Stripe script', () => {
    const blocks = doc([
      node('se', 'checkout-seats', {
        checkoutId: '01CO',
        itemId: 'sat',
        text: 'Restano "{n}" posti',
        show: 'low',
      }),
      node('su', 'checkout-summary', {}),
      node('no', 'checkout-seats', {}),
    ]);
    const out = renderBuilderPage(blocks, { tenantSlug: 'acme' });
    expect(out.html).toContain(
      '<div class="b-seats" hidden data-amable-seats="01CO" data-amable-item="sat" data-amable-tenant="acme" data-amable-text="Restano &quot;{n}&quot; posti" data-amable-below="10"></div>',
    );
    expect(out.html).toContain(
      '<div class="b-purchase" hidden data-amable-purchase data-amable-tenant="acme"></div>',
    );
    expect(out.html.match(/src="\/checkout-live\.js"/g)).toHaveLength(1);
    expect(out.html).not.toContain('src="/checkout.js"');
    expect(out.embeds).toEqual(['checkout-live']);
    // The editor shows a sample instead of an empty block.
    const editor = renderBuilderPage(blocks, { tenantSlug: 'acme', editable: true });
    expect(editor.html).toContain('data-b-embed-ph="checkout-seats">Restano &quot;4&quot; posti');
    expect(editor.html).toContain('data-b-embed-ph="checkout-summary"');
    expect(editor.html).toContain('Select a checkout');
    expect(editor.html).not.toContain('checkout-live.js');
  });

  it('embeds checkouts and offer blocks with one script and the Stripe CSP', () => {
    const sales = doc([
      node('co', 'checkout', { checkoutId: '01CO' }),
      node('of', 'checkout-offer', { display: 'buttons', buttonColor: '#16a34a' }),
    ]);
    const out = renderBuilderPage(sales, { tenantSlug: 'acme', pageId: '01PAGE' });
    expect(out.html).toContain(
      '<div data-amable-checkout="01CO" data-amable-tenant="acme" data-amable-page="01PAGE"></div>',
    );
    expect(out.html).toContain('data-amable-offer');
    expect(out.html).toContain('data-amable-buttons-only');
    expect(out.html.match(/src="\/checkout\.js"/g)).toHaveLength(1);
    expect(out.embeds).toEqual(['checkout']);
    const csp = builderPageCsp(out, []);
    expect(csp).toContain('https://js.stripe.com');
    expect(csp).toContain('frame-src https://www.youtube.com');
    expect(csp).toContain('https://hooks.stripe.com');
    expect(csp).toContain("connect-src 'self' https://api.stripe.com");
    const editor = renderBuilderPage(sales, { mode: 'editor', tenantSlug: 'acme' });
    expect(editor.html).toContain('data-b-embed-ph="checkout"');
    expect(editor.embeds).toEqual([]);
  });

  it('styles the offer parts in the editor copy and the published widget, hover on the single button', () => {
    const styled: ElementNode = {
      ...node('of', 'checkout-offer', {
        display: 'full',
        acceptLabel: 'Take it {amount}',
        declineLabel: 'Skip',
      }),
      styles: [
        {
          breakpoint: 'desktop',
          state: 'normal',
          props: { acceptBg: '#16a34a', titleColor: '#222222' },
        },
        { breakpoint: 'desktop', state: 'hover', props: { acceptBg: '#15803d' } },
      ],
    };
    const out = renderBuilderPage(doc([styled]), { tenantSlug: 'acme' });
    expect(out.html).toMatch(
      /\.b-offer__accept, \S+ \[data-amable-offer\]::part\(accept\)\{background-color: #16a34a\}/,
    );
    expect(out.html).toMatch(
      /\.b-offer__accept:hover,\S+ \[data-amable-offer\]::part\(accept\):hover\{background-color: #15803d\}/,
    );
    expect(out.html).toContain('::part(title){color: #222222; opacity: 1}');
    expect(out.html).toContain(
      'data-amable-accept-label="Take it {amount}" data-amable-decline-label="Skip"',
    );
    expect(out.html).not.toContain('data-amable-preview');
    expect(renderBuilderPage(doc([styled]), { tenantSlug: 'acme', preview: true }).html).toContain(
      'data-amable-preview',
    );
    const editor = renderBuilderPage(doc([styled]), { mode: 'editor', tenantSlug: 'acme' }).html;
    expect(editor).toContain(
      '<button type="button" class="b-offer__accept">Take it €47.00</button>',
    );
    expect(editor).toContain('class="b-offer__title"');
  });
});

describe('raw HTML pages', () => {
  const source =
    '<!doctype html><html><head><title>Raw</title></head><body><h1>Raw</h1></body></html>';

  it('validates html documents and keeps canvas validation for the rest', () => {
    expect(validatePageDocument({ editorKind: 'html', html: source })).toEqual({
      ok: true,
      document: { editorKind: 'html', html: source },
    });
    expect(validatePageDocument({ editorKind: 'html' }).ok).toBe(false);
    expect(validatePageDocument({ editorKind: 'html', html: source, body: [] }).ok).toBe(false);
    expect(validatePageDocument({ editorKind: 'html', html: 'x'.repeat(1_500_001) }).ok).toBe(
      false,
    );
    // The limit is in UTF-8 bytes: 600k "è" are 1.2 MB, 800k are 1.6 MB.
    expect(validatePageDocument({ editorKind: 'html', html: 'è'.repeat(600_000) }).ok).toBe(true);
    expect(validatePageDocument({ editorKind: 'html', html: 'è'.repeat(800_000) }).ok).toBe(false);
    expect(utf8Bytes('è😀')).toBe(6);
    const sizes: Array<[string, number]> = [
      ['a', 1],
      ['ß€', 5],
      ['日本語', 9],
      ['👩‍💻 ok', 14],
      ['\ud800x', 4],
    ];
    for (const [sample, bytes] of sizes) expect(utf8Bytes(sample)).toBe(bytes);
    expect(validatePageDocument(emptyBuilderDocument()).ok).toBe(true);
    expect(validatePageDocument({ body: [{ id: 'x', type: 'nope' }] }).ok).toBe(false);
  });

  it('serves the markup as written, adding only the tracker before </body>', () => {
    const plain = renderBuilderPage({ editorKind: 'html', html: source }, { tenantSlug: 'acme' });
    expect(plain).toMatchObject({ html: source, hasRawHtml: true, hasTracker: false, embeds: [] });
    const tracked = renderBuilderPage(
      { editorKind: 'html', html: source },
      { trackerSiteId: 'site_1', scriptOrigin: 'https://e.test' },
    );
    expect(tracked.hasTracker).toBe(true);
    expect(
      tracked.html.startsWith(
        '<!doctype html><html><head><title>Raw</title></head><body><h1>Raw</h1><script>',
      ),
    ).toBe(true);
    expect(tracked.html).toContain(
      '<script defer data-site="site_1" src="https://e.test/s.js"></script>\n</body></html>',
    );
    expect(tracked.html).not.toContain('b-container');
    expect(builderPageCsp(tracked, [])).toContain("script-src 'self' 'unsafe-inline' https:");
    const fragment = renderBuilderPage(
      { editorKind: 'html', html: '<p>no body tag</p>' },
      { trackerSiteId: 'site_1' },
    );
    expect(fragment.html.startsWith('<p>no body tag</p>\n<script>')).toBe(true);
    const editor = renderBuilderPage(
      { editorKind: 'html', html: source },
      { mode: 'editor', trackerSiteId: 'site_1' },
    );
    expect(editor.html).toBe(source);
  });
});
