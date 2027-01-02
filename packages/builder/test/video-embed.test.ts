import { describe, expect, it } from 'vitest';
import {
  BUILDER_LABELS_ES,
  BUILDER_LABELS_IT,
  builderDocumentSchema,
  builderPageCsp,
  expandTemplates,
  getWidgetDef,
  lintBuilderDocument,
  renderBuilderPage,
  type ElementNode,
  type PageImages,
  type RenderOptions,
} from '../src/index';

const VIDEO = 'V1StGXR8_Z5jdHi6B-myT';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaa';

const node = (
  id: string,
  type: string,
  settings: Record<string, unknown> = {},
  children: ElementNode[] = [],
): ElementNode => ({ id, type, settings, styles: [], children, locked: false });
const video = (id: string, embedId = VIDEO) => node(id, 'video-embed', { embedId });
/** A container with an offer, shown during a video. */
const offer = (settings: Record<string, unknown>, children: ElementNode[] = []) =>
  node('offer', 'container', settings, [
    node('cta', 'heading', { title: 'The offer' }),
    ...children,
  ]);

const doc = (...body: ElementNode[]) => builderDocumentSchema.parse({ editorKind: 'canvas', body });
const render = (body: ElementNode[], options: RenderOptions = {}) =>
  renderBuilderPage(doc(...body), { tenantSlug: 'acme', ...options });
/** Opening tag of the offer. */
const offerTag = (html: string) => /<div class="b-el b-offer [^>]*>/.exec(html)?.[0] ?? '';

describe('CRM video and gallery widgets', () => {
  it('publishes both with one script, and placeholders in the editor', () => {
    const body = [
      video('a'),
      video('b', OTHER),
      node('g', 'video-gallery', { embedId: OTHER }),
      node('no', 'video-embed'),
    ];
    const out = render(body, { scriptVersions: { video: 'abc' } });
    expect(out.html).toContain(
      `<div data-amable-video="${VIDEO}" data-amable-tenant="acme"></div>`,
    );
    expect(out.html).toContain(
      `<div data-amable-video-gallery="${OTHER}" data-amable-tenant="acme"></div>`,
    );
    expect(out.html).toContain('Select a video');
    expect(out.html.match(/<script async src="\/video\.js\?v=abc"><\/script>/g)).toHaveLength(1);
    expect(out.embeds).toEqual(['video']);

    const editor = render(body, { mode: 'editor' });
    expect(editor.html).toContain(`data-b-embed-ph="video-embed">Video: ${VIDEO}`);
    expect(editor.html).toContain('data-b-embed-ph="video-gallery"');
    expect(editor.html).not.toContain('video.js');
  });

  it('escapes what the author wrote as id', () => {
    const { html } = render([video('a', '"><script>x</script>'), offer({ _showAt: '5' })]);
    expect(html).not.toContain('<script>x</script>');
  });

  it('leaves the external video widget as it was', () => {
    const out = render([
      node('v', 'video', { videoType: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ' }),
    ]);
    expect(out.html).toContain('https://www.youtube.com/embed/dQw4w9WgXcQ');
    expect(out.embeds).toEqual([]);
  });

  it('has every text in Italian and Spanish', () => {
    const texts = [
      ...['video-embed', 'video-gallery'].flatMap((type) => {
        const def = getWidgetDef(type)!;
        return [
          def.title,
          ...def.sections.flatMap((s) => [
            s.label,
            ...s.controls.flatMap((c) => [c.label, c.description ?? c.label]),
          ]),
        ];
      }),
      ...getWidgetDef('container')!
        .sections.filter(({ id }) => id === 'container_showat')
        .flatMap((s) => [
          s.label,
          ...s.controls.flatMap((c) => [c.label, c.description ?? c.label]),
        ]),
    ];
    expect(texts.length).toBeGreaterThan(8);
    expect(texts.filter((text) => !BUILDER_LABELS_IT[text] || !BUILDER_LABELS_ES[text])).toEqual(
      [],
    );
  });
});

describe('CSP of a page with a CRM video', () => {
  const csp = (body: ElementNode[]) => {
    const page = render(body);
    return Object.fromEntries(
      builderPageCsp(page, ['abc'])
        .split('; ')
        .map((line) => {
          const [name = '', ...sources] = line.split(' ');
          return [name, sources];
        }),
    );
  };

  it('lets the player work, and the forms and checkouts its calls to action open', () => {
    for (const body of [[video('a')], [node('g', 'video-gallery', { embedId: OTHER })]]) {
      const page = csp(body);
      const both = csp([
        node('f', 'form', { formId: 'f1' }),
        node('c', 'checkout', { checkoutId: 'c1' }),
      ]);
      expect(page['media-src']).toEqual(["'self'", 'https:', 'blob:']);
      expect(page['worker-src']).toEqual(["'self'", 'blob:']);
      for (const name of ['script-src', 'frame-src', 'connect-src'])
        expect(page[name]).toEqual(both[name]);
      expect(page['script-src']).toEqual([
        "'self'",
        "'sha256-abc'",
        'https://challenges.cloudflare.com',
        'https://js.stripe.com',
      ]);
      expect(page['script-src']).not.toContain("'unsafe-inline'");
    }
  });

  it('also covers the embed code pasted in an HTML block, and nothing else changes', () => {
    expect(
      csp([node('h', 'html', { html: `<div data-amable-video="${VIDEO}"></div>` })])['media-src'],
    ).toContain('blob:');
    const plain = csp([node('t', 'heading', { title: 'Hi' })]);
    expect(plain['media-src']).toEqual(["'self'", 'https:']);
    expect(plain).not.toHaveProperty('worker-src');
  });
});

describe('container shown during a video', () => {
  it('is hidden in the served HTML until the second of its video', () => {
    for (const [written, seconds] of [
      ['14:40', 880],
      ['880', 880],
      [880, 880],
      ['1:02:03', 3723],
      ['0', 0],
    ] as const) {
      const { html } = render([video('a'), offer({ _showAt: written })]);
      expect(offerTag(html)).toContain(
        ` data-amable-show-at="${VIDEO}:${String(seconds)}" hidden>`,
      );
    }
    // The container sets `display` itself: the attribute alone would not hide it.
    expect(render([video('a')]).html).toContain(
      '[data-amable-show-at][hidden]{display:none!important}',
    );
  });

  it('waits for the chosen video, or the first one outside the container', () => {
    const tag = (settings: Record<string, unknown>, ...body: ElementNode[]) =>
      offerTag(render([...body, offer({ _showAt: '5', ...settings })]).html);
    expect(tag({}, video('a'), video('b', OTHER))).toContain(`"${VIDEO}:5"`);
    expect(tag({ _showAtVideo: OTHER }, video('a'), video('b', OTHER))).toContain(`"${OTHER}:5"`);
    const inside = render([offer({ _showAt: '5' }, [video('in')]), video('b', OTHER)]).html;
    expect(offerTag(inside)).toContain(`"${OTHER}:5"`);
    // A popup may never open: its video is the default only when it is the only one.
    const popup = node('pop', 'popup', {}, [video('p', OTHER)]);
    expect(tag({}, popup, video('a'))).toContain(`"${VIDEO}:5"`);
    expect(tag({}, popup)).toContain(`"${OTHER}:5"`);
  });

  it('stays visible when nobody could ever reveal it', () => {
    const cases: ElementNode[][] = [
      [offer({ _showAt: '5' })],
      [video('a'), offer({ _showAt: '5', _showAtVideo: OTHER })],
      [offer({ _showAt: '5' }, [video('in')])],
      [video('a'), offer({ _showAt: 'later' })],
      [video('a'), offer({ _showAt: '' })],
      [video('a'), offer({})],
    ];
    for (const body of cases) {
      const tag = offerTag(render(body).html);
      expect(tag).not.toBe('');
      expect(tag).not.toMatch(/hidden|data-amable-show-at/);
    }
  });

  it('finds the video of a synced template', () => {
    const page = expandTemplates(
      doc(node('ref', 'templateRef', { templateId: 't1' }), offer({ _showAt: '5' })),
      { t1: { name: 'Header', body: [video('a')] } },
    );
    expect(offerTag(renderBuilderPage(page, { tenantSlug: 'acme' }).html)).toContain(
      `"${VIDEO}:5"`,
    );
  });

  it('is visible in the editor, with its time, and in the draft preview', () => {
    const body = [video('a'), offer({ _showAt: '880' })];
    const editor = offerTag(render(body, { mode: 'editor' }).html);
    expect(editor).toContain('data-b-show-at="14:40"');
    for (const tag of [editor, offerTag(render(body, { preview: true }).html)]) {
      expect(tag).not.toMatch(/hidden|data-amable-show-at/);
    }
  });

  it('does not ask for its images first', () => {
    const file = '01HXMEDIAAAAAAAAAAAAAAAAAA.png';
    const images: PageImages = { [file]: [1600, 900] };
    const picture = node('pic', 'image', { image: { url: `/m/acme/${file}` } });
    const html = (settings: Record<string, unknown>) =>
      render([video('a'), node('offer', 'container', settings, [picture])], { images }).html;
    expect(html({})).toContain('fetchpriority="high"');
    expect(html({ _showAt: '14:40' })).not.toContain('fetchpriority="high"');
  });
});

describe('lint of a container shown during a video', () => {
  const lint = (...body: ElementNode[]) =>
    lintBuilderDocument(doc(...body)).warnings.map(({ path }) => path);

  it('accepts a video of the page', () => {
    expect(lint(video('a'), offer({ _showAt: '14:40' }))).toEqual([]);
    expect(lint(video('a'), offer({ _showAt: 880, _showAtVideo: VIDEO }))).toEqual([]);
    expect(
      lintBuilderDocument(doc(video('a'), node('g', 'video-gallery', { embedId: OTHER }))).stats
        .embeds,
    ).toEqual(['video-embed', 'video-gallery']);
  });

  it('warns about a missing video, one inside the container and an unreadable time', () => {
    expect(lint(offer({ _showAt: '5' }))).toEqual(['body.0.settings._showAtVideo']);
    expect(lint(video('a'), offer({ _showAt: '5', _showAtVideo: OTHER }))).toEqual([
      'body.1.settings._showAtVideo',
    ]);
    expect(lint(offer({ _showAt: '5' }, [video('in')]))).toEqual(['body.0.settings._showAtVideo']);
    expect(lint(video('a'), offer({ _showAt: 'later' }))).toEqual(['body.1.settings._showAt']);
    // The content of a template is not in the document: no false alarm.
    expect(lint(node('ref', 'templateRef', { templateId: 't1' }), offer({ _showAt: '5' }))).toEqual(
      [],
    );
  });

  it('warns when a device shows the container and not its video', () => {
    const onDesktop = node('d', 'container', { _hideMobile: 'yes' }, [video('a')]);
    const onMobile = (embedId: string) =>
      node('m', 'container', { _hideDesktop: 'yes', _hideTablet: 'yes' }, [video('b', embedId)]);
    expect(lint(onDesktop, onMobile(OTHER), offer({ _showAt: '5' }))).toEqual([
      'body.2.settings._showAtVideo',
    ]);
    // One video placed twice, or a container hidden on that device too.
    expect(lint(onDesktop, onMobile(VIDEO), offer({ _showAt: '5' }))).toEqual([]);
    expect(lint(onDesktop, offer({ _showAt: '5', _hideMobile: 'yes' }))).toEqual([]);
  });

  it('counts the embed codes written by hand', () => {
    const html = `<div data-amable-video="${VIDEO}"></div><div data-amable-video-gallery='${OTHER}'></div>`;
    expect(lintBuilderDocument({ editorKind: 'html', html }).stats.embeds).toEqual([
      'video-embed',
      'video-gallery',
    ]);
  });
});
