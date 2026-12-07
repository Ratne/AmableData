import { describe, expect, test } from 'vitest';
import {
  builderDocumentSchema,
  expandTemplates,
  findTemplateForbidden,
  inlineTemplates,
  renderBuilderPage,
  templateRefIds,
  validateBuilderDocument,
  type ElementNode,
} from '../src';

const el = (id: string, type: string, settings: Record<string, unknown> = {}, children: ElementNode[] = []): ElementNode =>
  ({ id, type, settings, styles: [], children, locked: false }) as unknown as ElementNode;
const ref = (id: string, templateId: string) => el(id, 'templateRef', { templateId });
const doc = (body: ElementNode[]) => builderDocumentSchema.parse({ editorKind: 'canvas', body });

const footer = {
  name: 'Footer',
  body: [el('box', 'container', {}, [el('txt', 'heading', { title: 'Footer text v2' })])],
};

describe('synced templates', () => {
  test('a page with a reference is a valid stored document', () => {
    expect(validateBuilderDocument(doc([el('s', 'container', {}, [ref('r1', 'T1')])])).ok).toBe(true);
  });

  test('collects the distinct template ids in page order', () => {
    const body = [ref('a', 'T2'), el('s', 'container', {}, [ref('b', 'T1'), ref('c', 'T2'), ref('d', '')])];
    expect(templateRefIds(body)).toEqual(['T2', 'T1']);
  });

  test('the live page shows the template content with no wrapper, twice with distinct ids', () => {
    const page = expandTemplates(doc([ref('top', 'T1'), el('mid', 'heading', { title: 'Page' }), ref('end', 'T1')]), { T1: footer });
    const { html } = renderBuilderPage(page);
    expect(html.match(/Footer text v2/g)).toHaveLength(2);
    expect(html).toContain('b-top-txt');
    expect(html).toContain('b-end-txt');
    expect(html).not.toContain('b-tpl');
    expect(html).not.toContain('templateRef');
  });

  test('in the editor the block is selectable as one, its content is not', () => {
    const page = expandTemplates(doc([ref('top', 'T1')]), { T1: footer });
    const { html } = renderBuilderPage(page, { mode: 'editor' });
    expect(html).toContain('data-b-id="top" data-b-type="templateRef"');
    expect(html).toContain('data-b-tpl="T1"');
    expect(html).toContain('Footer · synced');
    expect(html).toContain('Footer text v2');
    expect(html).not.toContain('data-b-id="top-txt"');
    expect(html).not.toContain('data-b-id="top-box"');
  });

  test('a missing template: placeholder in the editor, nothing on the live page', () => {
    const page = expandTemplates(doc([ref('r', 'GONE'), ref('e', '')]), { T1: footer });
    expect(renderBuilderPage(page, { mode: 'editor' }).html).toContain('Template not found');
    expect(renderBuilderPage(page, { mode: 'editor' }).html).toContain('Choose a synced template');
    const live = renderBuilderPage(page).html;
    expect(live).not.toContain('Template not found');
    expect(live).not.toContain('data-b-tpl');
  });

  test('a template never brings another template or a popup', () => {
    const tricky = {
      name: 'X',
      body: [el('box', 'container', {}, [ref('inner', 'T1'), el('pop', 'popup'), el('h', 'heading', { title: 'kept' })])],
    };
    const page = expandTemplates(doc([ref('r', 'X')]), { X: tricky, T1: footer });
    const html = renderBuilderPage(page).html;
    expect(html).toContain('kept');
    expect(html).not.toContain('Footer text v2');
    expect(html).not.toContain('b-r-pop');
    expect(findTemplateForbidden(tricky.body)?.id).toBe('inner');
    expect(findTemplateForbidden(footer.body)).toBeNull();
  });

  test('a template that would pass the node limit stays out', () => {
    const big = { name: 'Big', body: Array.from({ length: 5000 }, (_, i) => el(`n${i}`, 'heading')) };
    const page = expandTemplates(doc([ref('r', 'Big')]), { Big: big });
    expect(page.body[0]!.children).toHaveLength(0);
  });

  test('export inlines the content with fresh ids and stays valid', () => {
    const page = inlineTemplates(expandTemplates(doc([el('s', 'container', {}, [ref('r', 'T1')]), ref('gone', 'NO')]), { T1: footer }));
    expect(page.body).toHaveLength(1);
    expect(page.body[0]!.children[0]!.type).toBe('container');
    expect(page.body[0]!.children[0]!.id).not.toBe('r-box');
    expect(validateBuilderDocument(page).ok).toBe(true);
    expect(JSON.stringify(page)).not.toContain('templateRef');
  });
});
