// @vitest-environment jsdom
import { loadCatalog } from '@amable/i18n/client';
import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NumberInput } from '../src/features/analytics/funnel-builder/panels/form-bits';
import { OptionalNumber } from '../src/features/analytics/sources/source-editor';
import { sourceIssues, toDraft } from '../src/features/analytics/sources/tracking-fields';
import type { FieldMeta } from '../src/features/crm/field-catalog';
import { QueryBuilder } from '../src/features/search/query-builder';
import { emptyGroup, fieldCondition, toFilterGroup, type UiGroup } from '../src/features/search/query-model';
import { I18nProvider } from '../src/i18n';

let container: HTMLElement;
let root: Root;

async function render(language: string, element: ReactElement): Promise<HTMLInputElement> {
  vi.stubGlobal('navigator', { language, languages: [language], userAgent: 'test' });
  await loadCatalog(language.startsWith('es') ? 'es' : language.startsWith('it') ? 'it' : 'en');
  flushSync(() => root.render(createElement(I18nProvider, null, element)));
  return input();
}
function input(): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
  if (found === null) throw new Error('no number input');
  return found;
}
/** Types the text one character at a time, as a person does. */
async function type(text: string): Promise<void> {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  for (let i = text === '' ? 0 : 1; i <= text.length; i++) {
    flushSync(() => {
      set?.call(input(), text.slice(0, i));
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(input().value).toBe(text.slice(0, i));
  }
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('typed numbers in the notation of the reader', () => {
  const KINDS = new Map([
    ['value', 'number'],
    ['score', 'number'],
  ] as const);
  const FIELDS = [...KINDS].map(([field, kind]) => ({ field, kind, label: field, operators: ['equals'] }) as unknown as FieldMeta);
  let tree: UiGroup;
  let replace: (next: UiGroup) => void;
  const search = (value: string) => {
    const condition = { ...fieldCondition('value', 'equals'), value };
    function Harness() {
      const [group, setGroup] = useState<UiGroup>({ ...emptyGroup(), conditions: [condition] });
      tree = group;
      replace = setGroup;
      return createElement(QueryBuilder, { root: group, onChange: setGroup, fields: FIELDS, allowTags: false });
    }
    return createElement(Harness);
  };
  const filtered = () => (toFilterGroup(tree, KINDS)?.conditions[0] as { value?: unknown } | undefined)?.value;

  it.each([
    ['en-US', '1,234.5', '1234.5'],
    ['es-MX', '1,234.5', '1234.5'],
    ['it-IT', '1.234,5', '1234,5'],
    ['es-ES', '-1.234,50', '-1234,5'],
  ])('search conditions: %s %s', async (language, text, reopened) => {
    await render(language, search(''));
    await type(text);
    const expected = text.startsWith('-') ? -1234.5 : 1234.5;
    expect(filtered()).toBe(expected);
    flushSync(() => root.render(null));
    expect((await render(language, search(String(expected)))).value).toBe(reopened);
    expect(filtered()).toBe(expected);
  });

  it('search conditions: a text that is not a number is marked and does not follow a change of field', async () => {
    await render('en-US', search('5'));
    await type('12x');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(filtered()).toBeUndefined();
    flushSync(() => {
      replace({ ...tree, conditions: tree.conditions.map((c) => ({ ...c, field: 'score', value: '' }) as typeof c) });
    });
    expect(input().value).toBe('');
  });

  it('traffic source costs: a text that is not a number cannot be saved', async () => {
    const onChange = vi.fn();
    const field = await render('it-IT', createElement(OptionalNumber, { label: 'Cost', value: 1.234, onChange }));
    expect(field.value).toBe('1,234');
    await type('1.234,5');
    expect(onChange).toHaveBeenLastCalledWith(1234.5);
    await type('1,2,3');
    expect(onChange).toHaveBeenLastCalledWith(Number.NaN);
    await type('');
    expect(onChange).toHaveBeenLastCalledWith(null);

    const draft = toDraft({
      name: 'Ads',
      reserved_fields: {
        campaign: { url_param: 'campaign', source_token: '' },
        external: { url_param: 'click', source_token: '' },
      },
      fields: [],
      conversion: { mapping: [] },
    });
    expect(sourceIssues(draft).size).toBe(0);
    for (const key of ['default_cost_minor', 'cost_modifier_pct', 'postback_throttle_pct'] as const) {
      expect([...sourceIssues({ ...draft, [key]: Number.NaN }).keys()]).toContain(key);
    }
  });

  it('funnel settings read and show the same notation', async () => {
    const onChange = vi.fn();
    const field = await render('it-IT', createElement(NumberInput, { value: 12.5, onChange }));
    expect(field.value).toBe('12,5');
    await type('0,75');
    expect(onChange).toHaveBeenLastCalledWith(0.75);
  });
});
