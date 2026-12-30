// @vitest-environment jsdom
import { WIDGET_STRINGS } from '@amable/forms/strings';
import { beforeEach, expect, it, vi } from 'vitest';
import { CHECKOUT_STRINGS } from '../src/strings';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i += 1) await wait(10);
  expect(ready()).toBe(true);
}

const SUMMARY = {
  locale: 'it',
  status: 'pending',
  order_number: 'ORD-7',
  currency: 'EUR',
  total_minor: 18_000,
  items: [{ name: 'Sabato', quantity: 2 }],
  answers: [],
  participants_title: '',
  participants: [{ item: 'Sabato', answers: [{ label: 'Nome', value: '<b>Anna</b>' }] }],
  bank_transfer: {
    holder: 'Demo',
    iban: 'IT60',
    bic: '',
    bank_name: '',
    instructions: '',
    reference: 'ORD-7',
    currency: 'EUR',
    orders: [],
    total_minor: 18_000,
  },
};
const requests: string[] = [];

beforeEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  requests.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(
      `${init.method ?? 'GET'} ${new URL(url).pathname} ${typeof init.body === 'string' ? init.body : ''}`.trim(),
    );
    const answer = url.includes('/strings')
      ? { checkout: CHECKOUT_STRINGS.it, forms: WIDGET_STRINGS.it }
      : url.includes('/availability')
        ? {
            state: 'open',
            items: [
              { id: 'sat', state: 'open', left: 4 },
              { id: 'sun', state: 'sold_out', left: 0 },
              { id: 'old', state: 'after', left: 9 },
            ],
            sold_out_bumps: [],
          }
        : SUMMARY;
    return new Response(JSON.stringify(answer));
  });
});

const seats = (attributes: string) =>
  `<span hidden data-amable-seats="co_1" data-amable-tenant="acme" ${attributes}></span>`;

it('writes the seats left of an option in the page', async () => {
  document.body.innerHTML = [
    seats('data-amable-item="sat"'),
    seats('data-amable-item="sat" data-amable-text="Ultimi {n}!"'),
    seats('data-amable-item="sat" data-amable-below="3"'),
    seats('data-amable-item="sun" data-amable-sold-out-text="Finiti"'),
    seats('data-amable-item="old"'),
  ].join('');
  document.documentElement.lang = 'it-IT';
  await import('../src/widget/live');
  const spans = [...document.querySelectorAll<HTMLElement>('span')];
  await until(() => spans.filter((s) => !s.hidden).length === 3);
  expect(spans.map((s) => (s.hidden ? null : s.textContent))).toEqual([
    'Restano 4 posti',
    'Ultimi 4!',
    null,
    'Finiti',
    null,
  ]);
  expect(spans[3]?.getAttribute('data-state')).toBe('sold_out');
});

it('shows the purchase and takes its token out of the address', async () => {
  history.replaceState(null, '', '/grazie?amb_order=summary-token-0123456789&x=1');
  await import('../src/widget/live');
  const el = document.createElement('div');
  el.hidden = true;
  el.setAttribute('data-amable-purchase', '');
  el.setAttribute('data-amable-tenant', 'acme');
  document.body.append(el);
  await until(() => !el.hidden);
  const text = (el.shadowRoot?.querySelector('[data-ac-container]')?.textContent ?? '').replaceAll(
    '\u00a0',
    ' ',
  );
  for (const part of ['ORD-7', 'In attesa del bonifico', '180,00 €', 'IT60', '<b>Anna</b>'])
    expect(text).toContain(part);
  expect(location.search).toBe('?x=1');
  expect(requests).toContain('POST /c/acme/session/summary {"token":"summary-token-0123456789"}');
});
