// @vitest-environment jsdom
import { loadCatalog } from '@amable/i18n/client';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { FunnelPalette } from '../../src/features/analytics/funnel-builder/palette';
import { BuilderResourcesProvider } from '../../src/features/analytics/funnel-builder/resources';
import { I18nProvider } from '../../src/i18n';

it('finds the pages of a domain', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await loadCatalog('en');
  const pages = Array.from({ length: 7 }, (_, i) => {
    const address = `${i < 2 ? 'diari' : 'altro'}.example/p${String(i)}`;
    return { id: String(i), name: `Page ${String(i)}`, address, url: `https://${address}` };
  });
  const box = document.createElement('div');
  const root = createRoot(box);
  const palette = createElement(FunnelPalette, { hasTraffic: false, onAdd: () => undefined });
  const resources = { tenant: 'acme', siteId: 's', pages, sources: [] };
  act(() =>
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(BuilderResourcesProvider, { ...resources, children: palette }),
      ),
    ),
  );
  const listed = () => pages.filter(({ name }) => box.textContent.includes(name)).map((p) => p.id);
  expect(listed()).toHaveLength(7);
  const input = box.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'Diari.example',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(listed()).toEqual(['0', '1']);
  act(() => root.unmount());
});
