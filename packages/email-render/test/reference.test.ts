import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { richTextSchema } from '../../api-types/src/crm/common';
import {
  compileEmail,
  CONDITION_OPERATORS,
  createRecipientRenderer,
  EMAIL_DOCUMENT_REFERENCE,
  EMAIL_NODES,
  LIQUID_NODES,
} from '../src';
import { vipContext } from './fixtures';

const { nodes, marks, conditionOperators } = EMAIL_DOCUMENT_REFERENCE;

describe('email document reference', () => {
  it('covers exactly the declared email nodes, Liquid nodes and condition operators', () => {
    const names = Object.keys(nodes);
    expect(names.filter((name) => name.startsWith('email')).sort()).toEqual(
      Object.values(EMAIL_NODES).sort(),
    );
    expect(names.filter((name) => name.startsWith('liquid')).sort()).toEqual(
      Object.values(LIQUID_NODES).sort(),
    );
    expect(Object.keys(conditionOperators).sort()).toEqual([...CONDITION_OPERATORS].sort());
  });

  it('documents every literal node or mark handled by the serializers', () => {
    const documented = new Set([...Object.keys(nodes), ...Object.keys(marks)]);
    for (const filename of ['serialize-html.tsx', 'serialize-text.ts']) {
      const source = readFileSync(new URL(`../src/${filename}`, import.meta.url), 'utf8');
      // shortcut: the serializers dispatch on type with switch. Update this check if dispatch changes.
      const handled = [...source.matchAll(/^\s*case ['"]([^'"]+)['"]\s*:/gm)].map(
        (match) => match[1]!,
      );
      expect(handled, filename).not.toHaveLength(0);
      expect(
        handled.filter((type) => !documented.has(type)),
        filename,
      ).toEqual([]);
    }
  });

  const expectedHtml = {
    doc: 'Autumn news',
    paragraph: '<p',
    heading: '<h1',
    bulletList: '<ul',
    orderedList: 'start="2"',
    listItem: '<li',
    taskList: 'list-style-type: none',
    taskItem: '☑',
    blockquote: 'Quoted text',
    horizontalRule: '<hr',
    image: 'src="https://example.com/logo.png"',
    text: 'Autumn news',
    hardBreak: '<br',
    emailButton: 'href="https://example.com/app"',
    emailSpacer: 'height: 16px',
    emailSection: 'background-color: #12484f',
    emailColumns: 'Right column',
    emailColumn: 'Left column',
    emailHeader: 'src="https://example.com/logo.png"',
    emailFooter: 'Unsubscribe from these emails',
    emailPreheader: 'News for Ada',
    liquidVariable: 'Hi Ada',
    liquidCondition: 'Thanks for being a VIP.',
    liquidBranch: 'Thanks for being a VIP.',
    liquidRaw: '<p>Free shipping</p>',
    codeBlock: '<pre',
    inlineImage: 'src="https://example.com/logo.png"',
    bold: '<strong>Read this</strong>',
    italic: '<em>Read this</em>',
    underline: '<u>Read this</u>',
    strike: '<s>Read this</s>',
    code: '<code',
    superscript: '<sup>Read this</sup>',
    subscript: '<sub>Read this</sub>',
    highlight: '<mark',
    link: 'href="https://example.com/blog"',
    textStyle: 'color: #2563eb',
  } satisfies Record<keyof typeof nodes | keyof typeof marks, string>;

  it.each(Object.entries({ ...nodes, ...marks }))(
    '%s parses, compiles and renders',
    async (name, entry) => {
      expect(richTextSchema.safeParse(entry.example).success).toBe(true);
      const compiled = compileEmail(entry.example, {
        requireUnsubscribe: false,
        subject: 'Reference',
      });
      const output = await createRecipientRenderer(compiled).render(vipContext);
      expect(output.subject).toBe('Reference');
      expect(output.html).toContain(expectedHtml[name as keyof typeof expectedHtml]);
    },
  );
});
