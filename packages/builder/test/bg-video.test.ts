import { describe, expect, it } from 'vitest';
import { buildNodeCss, builderDocumentSchema, renderBuilderPage, type ElementNode } from '../src';

const section = (
  settings: Record<string, unknown>,
  styles: ElementNode['styles'] = [],
): ElementNode =>
  ({
    id: 's',
    type: 'container',
    settings,
    styles,
    children: [],
    locked: false,
  }) as unknown as ElementNode;

const page = (node: ElementNode, opts: Parameters<typeof renderBuilderPage>[1] = {}) =>
  renderBuilderPage(builderDocumentSchema.parse({ editorKind: 'canvas', body: [node] }), opts).html;

const videoTag = (html: string) => /<video[^>]*>/.exec(html)?.[0] ?? '';

describe('container background video', () => {
  it('renders a lazy muted video layer with the chosen options', () => {
    const tag = videoTag(
      page(
        section({
          _bgVideo: '/m/acme/01HX.mp4',
          _bgVideoStart: '5',
          _bgVideoEnd: '20',
          _bgVideoSpeed: '0.5',
          _bgVideoMobile: '',
        }),
      ),
    );
    expect(tag).toContain('data-src="/m/acme/01HX.mp4"');
    expect(tag).toContain('muted');
    expect(tag).toContain('playsinline');
    expect(tag).not.toMatch(/\ssrc=/);
    expect(tag).toContain('data-loop="1"');
    expect(tag).toContain('data-start="5"');
    expect(tag).toContain('data-end="20"');
    expect(tag).toContain('data-speed="0.5"');
    expect(tag).toMatch(/data-nomobile="\d+"/);
    expect(tag).toContain('data-pause="1"');
  });

  it('defaults to loop, mobile and pause on, normal speed, no start/end', () => {
    const tag = videoTag(page(section({ _bgVideo: 'https://cdn.example.invalid/v.mp4' })));
    expect(tag).toContain('data-loop="1"');
    expect(tag).toContain('data-pause="1"');
    expect(tag).not.toContain('data-nomobile');
    expect(tag).not.toContain('data-speed');
    expect(tag).not.toContain('data-start');
  });

  it('rewrites a library video to the public media base like images', () => {
    const html = page(section({ _bgVideo: 'http://localhost:8788/m/acme/01HXVIDEO.mp4' }), {
      mediaBaseUrl: '/m/acme/',
    });
    expect(videoTag(html)).toContain('data-src="/m/acme/01HXVIDEO.mp4"');
  });

  it('renders nothing for no video or an unsafe URL', () => {
    for (const v of [
      undefined,
      '',
      'javascript:alert(1)',
      '//evil.example/v.mp4',
      'http://cdn.example.invalid/v.mp4',
    ]) {
      const html = page(section({ _bgVideo: v }));
      expect(html).not.toContain('<video');
      expect(html).not.toMatch(/class="[^"]*b-has-bgvideo/);
    }
  });

  it('keeps the video under the overlay and the content', () => {
    const html = page(section({ _bgVideo: '/m/acme/01HX.mp4' }));
    expect(html).toMatch(/class="[^"]*b-has-bgvideo/);
    expect(html).toContain('.b-bgvideo{position:absolute;inset:0;overflow:hidden;z-index:-1');
    expect(html).toContain('.b-has-bgvideo{position:relative;isolation:isolate}');
  });

  it('sets the frame position as responsive CSS on the video', () => {
    const css = buildNodeCss(
      section({ _bgVideo: '/m/acme/01HX.mp4' }, [
        { breakpoint: 'desktop', state: 'normal', props: { _bgVideoPos: 'center top' } },
        { breakpoint: 'mobile', state: 'normal', props: { _bgVideoPos: 'left center' } },
      ]),
    );
    expect(css).toMatch(/\.b-s > \.b-bgvideo video\{object-position: ?center top\}/);
    expect(css).toMatch(
      /@media\(max-width:\d+px\)\{\.b-s > \.b-bgvideo video\{object-position: ?left center\}\}/,
    );
  });
});
