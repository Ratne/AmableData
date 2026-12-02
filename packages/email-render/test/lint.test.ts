import { describe, expect, it } from 'vitest';
import { EMAIL_DOCUMENT_REFERENCE, lintEmailDocument, type TiptapNode } from '../src';
import { newsletter } from './fixtures';

const doc = (...content: TiptapNode[]) => ({ type: 'doc', content });
const paragraph = (...content: TiptapNode[]): TiptapNode => ({ type: 'paragraph', content });
const text = (value: string): TiptapNode => ({ type: 'text', text: value });
const image = (attrs: TiptapNode['attrs']): TiptapNode => ({ type: 'image', attrs });

describe('email document lint', () => {
  it.each([
    ['unknown_node', [1], { type: 'unknown' }],
    ['unsupported_node', [1], { type: 'codeBlock' }],
    ['unsupported_node', [1, 0], paragraph(image({ src: 'https://example.test/test.png' }))],
    ['empty_text', [1, 0], paragraph(text(''))],
    ['nested_frame', [1, 0], { type: 'blockquote', content: [{ type: 'emailFooter' }] }],
    ['invalid_columns', [1], { type: 'emailColumns', content: [{ type: 'emailColumn' }] }],
    [
      'invalid_columns',
      [1],
      { type: 'emailColumns', content: Array.from({ length: 4 }, () => ({ type: 'emailColumn' })) },
    ],
    ['missing_condition_branch', [1], { type: 'liquidCondition', content: [paragraph()] }],
    [
      'invalid_variable_path',
      [1, 0],
      paragraph({ type: 'liquidVariable', attrs: { path: 'bad path' } }),
    ],
    [
      'invalid_variable_path',
      [1],
      {
        type: 'liquidCondition',
        attrs: { kind: 'field', field: 'bad path' },
        content: [{ type: 'liquidBranch' }],
      },
    ],
    [
      'liquid_in_image_alt',
      [1],
      image({ src: 'https://example.test/image.png', alt: '{{ name }}' }),
    ],
    ['unknown_mark', [1, 0], paragraph({ ...text('marked'), marks: [{ type: 'madeUp' }] })],
    ['unsupported_mark', [1, 0], paragraph({ ...text('colored'), marks: [{ type: 'textStyle' }] })],
  ] as const)('reports error %s at the node path %j', (code, path, node) => {
    expect(lintEmailDocument(doc(paragraph(text('Hello')), node))).toContainEqual({
      code,
      severity: 'error',
      path,
      message: expect.any(String),
    });
  });

  it.each([
    ['literal_liquid', [0, 0], paragraph(text('Hello {{ contact.first_name }}'))],
    ['invalid_link', [0], { type: 'emailButton', attrs: { href: '/relative' } }],
    ['invalid_link', [0, 0], paragraph({ ...text('Open'), marks: [{ type: 'link' }] })],
    ['invalid_link', [0], image({ src: 'https://example.test/image.png', href: 'relative' })],
    ['invalid_image', [0], image({ src: '/relative.png' })],
    [
      'invalid_variable_filter',
      [0, 0],
      paragraph({
        type: 'liquidVariable',
        attrs: { path: 'contact.first_name', filter: 'upcase | downcase' },
      }),
    ],
    ['unknown_attribute', [0], { ...paragraph(text('Hello')), attrs: { futureAttribute: true } }],
    [
      'unknown_attribute',
      [0, 0],
      paragraph({ ...text('marked'), marks: [{ type: 'bold', attrs: { discarded: true } }] }),
    ],
    ['external_image', [0], image({ src: 'https://example.test/image.png' })],
    ['external_image', [0], image({ src: '{{ contact.custom.logo_url }}' })],
  ] as const)('reports warning %s at the node path %j', (code, path, node) => {
    expect(lintEmailDocument(doc(node))).toContainEqual({
      code,
      severity: 'warning',
      path,
      message: expect.any(String),
    });
  });

  it('distinguishes workspace image assets from external references', () => {
    const workspaceAsset = 'https://pages.example.test/m/acme/logo.png';
    const issues = lintEmailDocument(
      doc(image({ src: workspaceAsset }), image({ src: 'https://example.test/image.png' })),
      { isWorkspaceAsset: (url) => url === workspaceAsset },
    );
    expect(issues.filter(({ code }) => code === 'external_image').map(({ path }) => path)).toEqual([
      [1],
    ]);
  });

  it('finds an external image inside a raw Liquid HTML block', () => {
    const workspaceAsset = 'https://pages.example.test/m/acme/logo.png';
    const raw = (src: string): TiptapNode => ({
      type: 'liquidRaw',
      attrs: { code: `{% if contact.first_name %}<img alt="Logo" src="${src}">{% endif %}` },
    });
    const issues = lintEmailDocument(
      doc(raw(workspaceAsset), raw('https://example.test/logo.png')),
      {
        isWorkspaceAsset: (url) => url === workspaceAsset,
      },
    );
    expect(issues.filter(({ code }) => code === 'external_image').map(({ path }) => path)).toEqual([
      [1],
    ]);
  });

  it('reports an empty subject and body and an automatically added footer', () => {
    expect(lintEmailDocument(doc(paragraph()), { subject: ' ' })).toEqual([
      { code: 'missing_subject', severity: 'warning', path: [], message: expect.any(String) },
      { code: 'empty_content', severity: 'warning', path: [], message: expect.any(String) },
      { code: 'footer_added', severity: 'info', path: [], message: expect.any(String) },
    ]);
  });

  it('accepts the newsletter and every editor-compatible reference example', () => {
    expect(lintEmailDocument(newsletter).filter(({ severity }) => severity === 'error')).toEqual(
      [],
    );
    for (const [name, entry] of Object.entries({
      ...EMAIL_DOCUMENT_REFERENCE.nodes,
      ...EMAIL_DOCUMENT_REFERENCE.marks,
    })) {
      if ('editor' in entry && entry.editor === false) continue;
      expect(
        lintEmailDocument(entry.example).filter(({ severity }) => severity === 'error'),
        name,
      ).toEqual([]);
    }
  });
});
