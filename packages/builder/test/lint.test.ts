import { describe, expect, it } from 'vitest';
import {
  BUILDER_LIMITS,
  lintBuilderDocument,
  validatePageDocument,
  type ElementNodeInput,
} from '../src';

function lint(input: unknown, mediaBaseUrl?: string) {
  const parsed = validatePageDocument(input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return lintBuilderDocument(parsed.document, mediaBaseUrl);
}

describe('builder document lint', () => {
  it('accepts the documented nesting limit and rejects one additional level', () => {
    let node: ElementNodeInput = { id: 'leaf', type: 'heading' };
    for (let i = 1; i < BUILDER_LIMITS.maxDepth; i++) {
      node = { id: 'container-' + i, type: 'container', children: [node] };
    }
    expect(lint({ body: [node] }).stats.depth).toBe(BUILDER_LIMITS.maxDepth);
    const overLimit = validatePageDocument({
      body: [{ id: 'extra', type: 'container', children: [node] }],
    });
    expect(overLimit).toEqual({
      ok: false,
      issues: [
        {
          path: 'body.0' + '.children.0'.repeat(BUILDER_LIMITS.maxDepth),
          message: 'nesting deeper than ' + BUILDER_LIMITS.maxDepth,
        },
      ],
    });
  });
  it('reports misplaced controls, misspellings and unusable values at their input paths', () => {
    const { warnings, stats } = lint({
      body: [
        {
          id: 'hero',
          type: 'container',
          settings: { _direction: 'row', typo: true, _shapeTopType: 'missing' },
          styles: [{ props: { _direction: 'sideways', _padding: 20 } }],
          children: [
            {
              id: 'text',
              type: 'heading',
              styles: [{ props: { title: 'Title', typography: { fontWeight: 900 } } }],
            },
          ],
        },
      ],
    });
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'body.0.settings._direction',
          hint: 'Move "_direction" to styles[].props.',
        }),
        expect.objectContaining({ path: 'body.0.settings.typo' }),
        expect.objectContaining({ path: 'body.0.settings._shapeTopType' }),
        expect.objectContaining({ path: 'body.0.styles.0.props._direction' }),
        expect.objectContaining({ path: 'body.0.styles.0.props._padding' }),
        expect.objectContaining({ path: 'body.0.children.0.styles.0.props.title' }),
        expect.objectContaining({ path: 'body.0.children.0.styles.0.props.typography.fontWeight' }),
      ]),
    );
    expect(stats).toMatchObject({ nodes: 2, depth: 2, has_raw_html: false });
  });

  it('checks nested links and popup IDs and distinguishes workspace media from external resources', () => {
    const { warnings, stats } = lint(
      {
        body: [
          {
            id: 'menu',
            type: 'nav-menu',
            settings: { items: [{ label: 'Jump', link: { url: '#missing' } }] },
          },
          { id: 'button', type: 'button', settings: { action: 'open_popup', popupId: 'missing' } },
          { id: 'form', type: 'form', settings: { formId: 'example' } },
          {
            id: 'local',
            type: 'image',
            settings: { image: { url: 'https://edge.example.test/m/acme/local.png' } },
          },
          {
            id: 'external',
            type: 'image',
            settings: { image: { url: 'https://example.test/remote.png' } },
          },
          {
            id: 'legacy',
            type: 'image',
            settings: { image: { url: 'https://legacy.example.test/m/old/local.png' } },
          },
        ],
      },
      'https://edge.example.test/m/acme/',
    );
    expect(warnings.map(({ path }) => path)).toEqual([
      'body.0.settings.items.0.link',
      'body.1.settings.popupId',
      'body.4.settings.image',
    ]);
    expect(stats.embeds).toEqual(['form']);
  });

  it('reports raw HTML resources with UTF-8 byte counts', () => {
    const result = lint({
      editorKind: 'html',
      html: '<img src="https://example.test/a.png" alt="é">',
    });
    expect(result.warnings).toMatchObject([
      { path: 'html', message: expect.stringContaining('external') },
    ]);
    expect(result.stats).toMatchObject({ nodes: 0, depth: 0, bytes: 82, has_raw_html: true });
  });

  it('distinguishes workspace media, relative URLs and external srcset candidates in raw HTML', () => {
    const base = 'https://edge.example.test/m/acme/';
    const html =
      '<img srcset="./relative.png 1x, /m/acme/local.png 2x"><div data-amable-offer></div>';
    expect(lint({ editorKind: 'html', html }, base)).toMatchObject({
      warnings: [],
      stats: { embeds: ['checkout-offer'] },
    });
    const blocks = '<span data-amable-seats="co_1"></span><div data-amable-purchase></div>';
    expect(lint({ editorKind: 'html', html: blocks }, base).stats.embeds).toEqual([
      'checkout-seats',
      'checkout-summary',
    ]);
    for (const url of ['/m/other/file.png', '//other.example.test/image.png']) {
      const result = lint(
        { editorKind: 'html', html: '<img srcset="/m/acme/local.png 1x, ' + url + ' 2x">' },
        base,
      );
      expect(result.warnings).toMatchObject([
        { path: 'html', message: expect.stringContaining('external') },
      ]);
    }
  });
});
