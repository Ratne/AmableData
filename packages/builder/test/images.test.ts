import { describe, expect, it } from 'vitest';
import { lighterImages, renderBuilderPage, type PageImages } from '../src';

const A = '01HXMEDIAAAAAAAAAAAAAAAAAA.png';
const B = '01HXMEDIABBBBBBBBBBBBBBBBB.jpg';
const BIG = '01HXMEDIACCCCCCCCCCCCCCCCC.jpg';
const NEW = '01HXMEDIADDDDDDDDDDDDDDDDD.png';
const images: PageImages = { [A]: [1080, 1350], [B]: [300, 200], [BIG]: [4000, 3000], [NEW]: null };
const url = (file: string) => `/m/acme/${file}`;

const node = (id: string, type: string, settings: object, extra: object = {}) => ({
  id,
  type,
  settings,
  styles: [],
  children: [],
  locked: false,
  ...extra,
});
const render = (body: unknown[], extra: object = {}, options: object = { images }) =>
  renderBuilderPage({ editorKind: 'canvas', body, tokens: {}, ...extra } as never, {
    mediaBaseUrl: '/m/acme/',
    ...options,
  }).html.replace(/^[\s\S]*<body>/, '');
const image = (id: string, file: string, extra: object = {}, settings: object = {}) =>
  node(id, 'image', { image: { url: url(file) }, ...settings }, extra);
const tags = (html: string) => html.match(/<img[^>]*>/g) ?? [];

describe('author HTML', () => {
  it('changes only the format of our own images, byte for byte the same elsewhere', () => {
    const html = [
      '<!-- <img src="/m/acme/',
      A,
      '"> -->',
      `<script>var t='<img src="${url(A)}">'</script>`,
      `<IMG alt="a > b" SRC='${url(A)}' width=50 data-src="${url(B)}">`,
      `<img src=https://t.acme.test${url(B)}>`,
      `<img src="${url(A)}" srcset="${url(B)} 2x">`,
      '<img src="/m/acme/01HXNOTOURSAAAAAAAAAAAAAAA.png"><img src="https://cdn.test/a.png">',
      `<img src="${url(A)}?x=1"><img src="${url(A)}`,
    ].join('\n');
    const out = lighterImages(html, images);
    expect(out).toBe(
      html
        .replace(`SRC='${url(A)}'`, `SRC='${url(A)}?w=full'`)
        .replace(`src=https://t.acme.test${url(B)}`, `src=https://t.acme.test${url(B)}?w=full`),
    );
  });

  it('keeps the quotes of the author, so nothing around the address can break', () => {
    const inAttribute = `<div data-h="<img src='${url(A)}'>">x</div>`;
    expect(lighterImages(inAttribute, images)).toBe(inAttribute.replace(".png'", ".png?w=full'"));
    const odd = `<img src='https://x"onmouseover="alert(1)${url(A)}'>`;
    expect(lighterImages(odd, images)).toBe(odd);
  });

  it('reads broken HTML in linear time', () => {
    for (const piece of ['<img ', '<img "', '<img \'"', '<picture><img ', '<!-- ', '<img src="a']) {
      const html = piece.repeat(50_000);
      const start = Date.now();
      expect(lighterImages(html, images)).toBe(html);
      expect(Date.now() - start, piece).toBeLessThan(1_000);
    }
  });

  it('handles another file per device inside <picture>, each at its own size', () => {
    const html = `<picture><source media="(max-width:767px)" srcset="${url(B)}"/><img src="${url(A)}" alt=""/></picture>`;
    expect(lighterImages(html, images, () => '100vw')).toBe(
      `<picture><source media="(max-width:767px)" srcset="${url(B)}?w=full"/><img src="${url(A)}?w=full" alt=""/></picture>`,
    );
  });

  it('leaves an HTML page alone without images, and in previews', () => {
    const html = `<!doctype html><html><body><img src="${url(A)}"></body></html>`;
    const page = (options: object) => renderBuilderPage({ editorKind: 'html', html }, options).html;
    expect(page({})).toBe(html);
    expect(page({ images, preview: true })).toBe(html);
    expect(page({ images, mode: 'editor' })).toBe(html);
    expect(page({ images })).toBe(html.replace(`${A}"`, `${A}?w=full"`));
  });
});

describe('images of the widgets', () => {
  it('writes dimensions and a choice of widths, never wider than the file', () => {
    const [a, b, big, unknown] = tags(
      render([image('a', A), image('b', B), image('c', BIG), image('d', NEW)]),
    );
    expect(a).toContain('width="1080" height="1350"');
    expect(a).toContain(
      `srcset="${url(A)}?w=320 320w, ${url(A)}?w=640 640w, ${url(A)}?w=960 960w, ${url(A)}?w=full 1080w"`,
    );
    expect(a).toContain('sizes="(max-width:1080px) 100vw, 1080px"');
    expect(a).toContain(`src="${url(A)}?w=full"`);
    expect(b).toContain(`width="300" height="200" src="${url(B)}?w=full"`);
    expect(b).not.toContain('srcset');
    expect(big).toContain(`${url(BIG)}?w=1920 1920w"`);
    expect(big).toContain(`src="${url(BIG)}?w=1920"`);
    expect(big).not.toContain('w=full');
    // Not measured yet: same size as before, only lighter.
    expect(unknown).toBe(`<img src="${url(NEW)}?w=full" alt="" loading="lazy"/>`);
  });

  it('writes no dimensions where they would fight with the author', () => {
    const tall = image('a', A, {
      styles: [
        { breakpoint: 'mobile', state: 'normal', props: { height: { size: 200, unit: 'px' } } },
      ],
    });
    const only = `<img src="${url(A)}?w=full"`;
    expect(tags(render([tall]))[0]).toContain(only);
    expect(
      tags(
        render([image('a', A)], {
          customCss: '@media(min-width:1px){.hero img{border:0;height:40px}}',
        }),
      )[0],
    ).toContain(only);
    expect(
      tags(render([image('a', A, {}, { _customCss: 'selector img{height:50px}' })]))[0],
    ).toContain(only);
    expect(tags(render([image('a', A)], { customCss: '.x{height:40px}' }))[0]).toContain('srcset');
    expect(
      tags(render([node('t', 'html', { html: `<img src="${url(A)}" height="40">` })]))[0],
    ).toBe(`<img src="${url(A)}?w=full" height="40">`);
  });

  it('asks for small versions of logos and icons, and for the share of a column in a gallery', () => {
    const [logo] = tags(render([node('n', 'nav-menu', { logo: { url: url(A) }, items: [] })]));
    expect(logo).toContain('sizes="200px"');
    const [first] = tags(
      render([node('g', 'image-gallery', { columns: '4', items: [{ image: { url: url(A) } }] })]),
    );
    expect(first).toContain('sizes="25vw"');
  });

  it('loads first only the first big image near the top, and never one hidden on some devices', () => {
    const high = (body: unknown[]) =>
      tags(render(body)).map(
        (tag) => tag.includes('fetchpriority="high"') && !tag.includes('lazy'),
      );
    const text = (id: string) => node(id, 'heading', { title: id });
    const box = (id: string, children: unknown[], settings: object = {}) =>
      node(id, 'container', settings, { children });
    expect(
      high([
        node('n', 'nav-menu', { logo: { url: url(B) }, items: [] }),
        box('c', [image('a', A), image('b', A)]),
      ]),
    ).toEqual([false, true, false]);
    expect(high([text('1'), text('2'), text('3'), image('a', A)])).toEqual([false]);
    expect(high([box('c', [image('a', A)], { _hideMobile: 'yes' }), image('b', A)])).toEqual([
      false,
      false,
    ]);
  });

  it('keeps the editor, the previews and installations without Images as they were', () => {
    const plain = `<img src="${url(A)}" alt="" loading="lazy"/>`;
    for (const options of [{}, { images, preview: true }, { images, mode: 'editor' }]) {
      expect(tags(render([image('a', A)], {}, options))[0]).toBe(plain);
    }
  });

  it('preloads the background of the first section, the same file the CSS asks for', () => {
    const page = (
      styles: object[],
      settings: object = {},
      children: unknown[] = [],
      options: object = { images },
    ) =>
      renderBuilderPage(
        {
          editorKind: 'canvas',
          tokens: {},
          body: [
            node('n', 'nav-menu', { items: [] }),
            node('c', 'container', settings, { styles, children }),
            node('d', 'container', {}, { styles: [style({ _bgImage: { url: url(A) } })] }),
          ],
        } as never,
        { mediaBaseUrl: '/m/acme/', ...options },
      ).html;
    const style = (props: object, breakpoint = 'desktop') => ({
      breakpoint,
      state: 'normal',
      props,
    });
    const cover = style({ _bgImage: { url: url(BIG) }, _bgSize: 'cover' });
    const preloads = (html: string) => html.match(/<link rel="preload" as="image"[^>]*>/g) ?? [];
    expect(preloads(page([cover]))).toEqual([
      `<link rel="preload" as="image" href="${url(BIG)}?w=1920" fetchpriority="high"/>`,
    ]);
    // One priority only: the big image wins.
    const both = page([cover], {}, [image('i', A)]);
    expect(both.match(/fetchpriority/g)).toHaveLength(1);
    expect(preloads(both)).toHaveLength(1);
    expect(preloads(page([cover, style({ _bgImage: { url: url(A) } }, 'mobile')]))).toEqual([]);
    expect(preloads(page([cover], { _hideMobile: 'yes' }))).toEqual([]);
    expect(preloads(page([]))).toEqual([]);
    expect(preloads(page([cover], {}, [], {}))).toEqual([]);
  });

  it('limits a background only when its size on the page does not depend on the file', () => {
    const css = (props: object, breakpoint = 'desktop') =>
      renderBuilderPage(
        {
          editorKind: 'canvas',
          tokens: {},
          body: [node('c', 'container', {}, { styles: [{ breakpoint, state: 'normal', props }] })],
        } as never,
        { images, mediaBaseUrl: '/m/acme/' },
      ).html;
    const bg = { _bgImage: { url: url(BIG) } };
    expect(css({ ...bg, _bgSize: 'cover' })).toContain(`url("${url(BIG)}?w=1920")`);
    expect(css(bg)).toContain(`url("${url(BIG)}?w=full")`);
    expect(css({ ...bg, _bgSize: 'auto' })).toContain('?w=full');
    expect(css({ ...bg, _bgSize: 'cover' }, 'mobile')).toContain('?w=full');
  });
});
