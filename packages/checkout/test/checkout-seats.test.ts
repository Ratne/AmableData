// @vitest-environment jsdom
import { WIDGET_STRINGS } from '@amable/forms/strings';
import { h, render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutAvailability, CompleteResult, PublicCheckoutConfig } from '../src/public';
import type { CheckoutDefinitionInput } from '../src/schema';
import { CHECKOUT_STRINGS } from '../src/strings';
import type { ApiResult } from '../src/widget/api';
import { Checkout } from '../src/widget/Checkout';
import { noWindow, publicConfig } from './config';

const it_ = CHECKOUT_STRINGS.it;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !ready(); i += 1) await wait(10);
  expect(ready()).toBe(true);
}
const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });

const field = (key: string, label: string, extra: object = {}) =>
  ({ id: key, key, kind: 'text', label, ...extra }) as never;
const DATES: CheckoutDefinitionInput['items'] = [
  { id: 'sat', kind: 'product', ref_id: 'p1', label: 'Sabato', max_quantity: 4 },
  { id: 'sun', kind: 'product', ref_id: 'p2', label: 'Domenica' },
];
const open = (sat: number | null = null): CheckoutAvailability => ({
  state: 'open',
  items: [
    { id: 'sat', state: 'open', left: sat },
    { id: 'sun', state: 'open', left: null },
  ],
  sold_out_bumps: [],
});

const QUOTE = {
  currency: 'EUR',
  lines: [],
  subtotal_minor: 9000,
  discount_minor: 0,
  tax_minor: 0,
  total_minor: 9000,
  recurring: null,
  promo: null,
  discounts: [],
};

let answer: {
  availability: CheckoutAvailability;
  session: ApiResult<unknown>;
  complete: CompleteResult;
};
let calls: { session: Array<Record<string, unknown>>; tokens: string[]; leads: number };
let host: HTMLElement;

beforeEach(() => {
  sessionStorage.clear();
  calls = { session: [], tokens: [], leads: 0 };
  answer = {
    availability: open(),
    session: ok({
      session_token: 't'.repeat(64),
      intent: { kind: 'bank_transfer', client_secret: null, redirect_url: null },
      quote: QUOTE,
    }),
    complete: {
      status: 'paid',
      message: null,
      next: { kind: 'thank_you', url: null },
      order_number: 'ORD-1',
      success_message: '',
      bank_transfer: null,
      summary: null,
    },
  };
});
afterEach(() => {
  render(null, host);
  document.body.innerHTML = '';
});

function show(
  definition: CheckoutDefinitionInput,
  extra: Partial<PublicCheckoutConfig> = {},
  availability: CheckoutAvailability | null = null,
): void {
  const config = publicConfig(
    {
      ...definition,
      settings: { item_selection: 'one', allow_quantity: true, ...definition.settings },
    },
    extra,
  );
  const api = {
    quote: async () => ({ ok: false, failure: { status: 0, error: '', message: '', details: [] } }),
    lead: async () => {
      calls.leads += 1;
      return ok({ ok: true });
    },
    availability: async (_id: string, token: string) => {
      calls.tokens.push(token);
      return ok(answer.availability);
    },
    session: async (_id: string, payload: Record<string, unknown>) => {
      calls.session.push(payload);
      return answer.session;
    },
    complete: async () => ok(answer.complete),
  };
  host = document.createElement('div');
  const paymentHost = document.createElement('div');
  document.body.append(host, paymentHost);
  render(
    h(Checkout, {
      config,
      api: api as never,
      strings: it_,
      fieldStrings: WIDGET_STRINGS.it,
      locale: 'it',
      host,
      paymentHost,
      preview: false,
      availability,
    }),
    host,
  );
}

const text = () => (host.textContent ?? '').replaceAll('\u00a0', ' ');
const button = (label: string) =>
  [...host.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  )!;
async function press(label: string): Promise<void> {
  button(label).click();
  await wait(20);
}
async function type(id: string, value: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(5);
}
async function buy(): Promise<void> {
  await type('ac-email', 'anna@example.test');
  await type('ac-given_name', 'Anna');
  await type('ac-family_name', 'Esempio');
  host
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await wait(40);
}

describe('quantity', () => {
  it('shows price × quantity and stays inside the limits', async () => {
    show({ items: DATES });
    expect(text()).toContain('90,00 €');
    expect(button(it_.quantityLess).disabled).toBe(true);
    await press(it_.quantityMore);
    expect(text()).toContain('180,00 €');
    expect(text()).toContain('2 × 90,00 €');
    await press(it_.quantityMore);
    await press(it_.quantityMore);
    expect(button(it_.quantityMore).disabled).toBe(true);
    const typed = host.querySelector<HTMLInputElement>('.ac-qty')!;
    typed.value = '99';
    typed.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(20);
    expect(typed.value).toBe('4');
    expect(text()).toContain('4 × 90,00 €');
  });

  it('spells out the price tiers', async () => {
    show({
      items: [
        { ...DATES![0]!, quantity: 3, price_tiers: [{ from_quantity: 2, price_minor: 7000 }] },
      ],
    });
    expect(text()).toContain('230,00 €');
    expect(text()).toContain('1 × 90,00 € + 2 × 70,00 €');
  });
});

describe('fields by option and quantity', () => {
  it('hides them with their section title', async () => {
    show({
      items: DATES,
      fields: [
        field('h', 'Gruppo', { kind: 'heading' }),
        field('same', 'Stesso gruppo?', {
          required: true,
          show_for: { items: ['sat'], min_quantity: 2 },
        }),
      ],
    });
    expect(text()).not.toContain('Gruppo');
    expect(text()).not.toContain(it_.detailsTitle);
    await press(it_.quantityMore);
    expect(text()).toContain('Gruppo');
    expect(text()).toContain('Stesso gruppo?');
    expect(text()).toContain(it_.detailsTitle);
    // A required field only stops who sees it.
    await buy();
    expect(calls.session).toHaveLength(0);
    host.querySelectorAll<HTMLInputElement>('input[name="ac-item"]')[1]!.click();
    await wait(20);
    expect(text()).not.toContain('Stesso gruppo?');
    await buy();
    expect(calls.session).toHaveLength(1);
  });
});

describe('second address line', () => {
  const ADDRESS = {
    'ac-address_line1': 'Via Roma 1',
    'ac-address_city': 'Roma',
    'ac-address_postal_code': '00100',
  };
  async function order(contact: object, extra: Partial<PublicCheckoutConfig> = {}) {
    show({ items: DATES, contact: { address: 'required', ...contact } }, extra);
    for (const [id, value] of Object.entries(ADDRESS)) await type(id, value);
    const shown = host.querySelector<HTMLInputElement>('#ac-address_line2')?.value ?? null;
    await buy();
    const buyer = calls.session[0]?.['buyer'] as { address: { line2: string } };
    return { shown, sent: buyer.address.line2 };
  }
  beforeEach(() => history.replaceState(null, '', '/?address_line2=Scala+B'));
  afterEach(() => history.replaceState(null, '', '/'));

  it('takes the value of the page URL and never stops the purchase', async () => {
    const seen = { shown: 'Scala B', sent: 'Scala B' };
    expect(await order({ address_line2: 'optional' })).toEqual(seen);
  });

  it('hidden: not shown, and the value of the page URL is not sent', async () => {
    expect(await order({ address_line2: 'hidden' })).toEqual({ shown: null, sent: '' });
  });

  it('is shown when the configuration does not mention it', async () => {
    const { address_line2: _, ...contact } = publicConfig({
      contact: { address: 'required' },
    }).contact;
    const seen = { shown: 'Scala B', sent: 'Scala B' };
    expect(await order({}, { contact: contact as never })).toEqual(seen);
  });
});

describe('payment element', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['only the card', ['card'], { layout: 'tabs', wallets: { link: 'never' } }],
    ['card and Link', ['card', 'link'], { layout: 'tabs' }],
  ] as const)('%s', async (name, types, options) => {
    const create = vi.fn(() => ({ mount: () => undefined }));
    vi.stubGlobal('Stripe', () => ({ elements: () => ({ create, update: () => undefined }) }));
    show(
      { items: DATES, payments: { stripe_methods: { mode: 'custom', types: [...types] } } },
      {
        stripe_publishable_key: `pk_test_${name}`,
        payments: {
          ...publicConfig({ payments: { stripe_methods: { mode: 'custom', types: [...types] } } })
            .payments,
          card: true,
          card_flow: 'element',
        },
      },
    );
    await until(() => create.mock.calls.length > 0);
    expect(create.mock.calls).toEqual([['payment', options]]);
  });
});

describe('participants', () => {
  const participants = {
    enabled: true,
    fields: [
      field('name', 'Nome partecipante', { required: true }),
      field('level', 'Livello', {
        kind: 'radio',
        options: [
          { value: 'base', label: 'Base' },
          { value: 'pro', label: 'Avanzato' },
        ],
      }),
    ],
  };

  it('asks the fields once per person and keeps the answers', async () => {
    show({ items: DATES, participants });
    await press(it_.quantityMore);
    expect(text()).toContain('Partecipante 2');
    await buy();
    expect(calls.session).toHaveLength(0);
    expect(host.querySelectorAll('.ac-person .af-error')).toHaveLength(2);
    await type('af-name-0', 'Anna');
    await type('af-name-1', 'Bea');
    // One radio group per person.
    const radios = [...host.querySelectorAll<HTMLInputElement>('.ac-person input[type=radio]')];
    radios[0]!.click();
    radios[3]!.click();
    await wait(20);
    // Another date, same people.
    host.querySelectorAll<HTMLInputElement>('input[name="ac-item"]')[1]!.click();
    await wait(20);
    await press(it_.quantityMore);
    await buy();
    expect(calls.session[0]?.['participants']).toEqual([
      { name: 'Anna', level: 'base' },
      { name: 'Bea', level: 'pro' },
    ]);
  });
});

describe('seats', () => {
  const live = { live: true };

  it('shows the seats left and stops the quantity there', async () => {
    show({ items: DATES }, live, open(2));
    expect(text()).toContain('Restano 2 posti');
    await press(it_.quantityMore);
    expect(button(it_.quantityMore).disabled).toBe(true);
  });

  it('starts from an option on sale, but never changes the one the buyer chose', async () => {
    const satGone: CheckoutAvailability = {
      ...open(),
      items: [
        { id: 'sat', state: 'sold_out', left: 0 },
        { id: 'sun', state: 'open', left: null },
      ],
    };
    show({ items: DATES }, live, satGone);
    const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[name="ac-item"]')];
    expect(radios().map((r) => [r.checked, r.disabled])).toEqual([
      [false, true],
      [true, false],
    ]);
    expect(text()).toContain('Esaurito');
    render(null, host);

    show({ items: DATES }, live, open());
    await press(it_.quantityMore);
    answer.availability = satGone;
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => text().includes('Esaurito'));
    await wait(40);
    expect(radios().some((r) => r.checked)).toBe(false);
    await buy();
    expect(calls.session).toHaveLength(0);
    expect(text()).toContain(it_.pickAtLeastOne);
  });

  it('says why the server refused and reads the seats again', async () => {
    answer.session = {
      ok: false,
      failure: {
        status: 422,
        error: 'validation_failed',
        message: '',
        details: [{ path: 'selection.seats', message: 'not_enough_seats' }],
      },
    };
    show({ items: DATES }, live, open(4));
    await press(it_.quantityMore);
    answer.availability = open(1);
    await buy();
    expect(text()).toContain(it_.notEnoughSeats);
    expect(text()).toContain('Resta 1 posto');
    // Asked with the token of the purchase, so its own seats are not counted as taken.
    expect(calls.tokens.at(-1)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('replaces the form while nothing can be bought', async () => {
    const opens = Date.UTC(new Date().getFullYear() + 1, 0, 15, 9, 0);
    const sales = { ...publicConfig({}).sales, opens_at: opens, before_message: 'Ti aspettiamo' };
    show({ items: DATES }, { ...live, sales }, { ...open(), state: 'before' });
    expect(text()).toMatch(/Le vendite aprono il 15 gennaio.*10:00/);
    expect(text()).toContain('Ti aspettiamo');
    expect(host.querySelector('form')).toBeNull();
    answer.availability = open();
    await wait(60);
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => host.querySelector('form') !== null);
  });

  it('tells when an option opens', () => {
    const opens = Date.UTC(new Date().getFullYear() + 1, 0, 15, 9, 0);
    const base = publicConfig({ items: DATES });
    const items = base.items.map((i) =>
      i.id === 'sun' ? { ...i, sales: { ...noWindow, opens_at: opens } } : i,
    );
    show(
      { items: DATES },
      { ...live, items },
      {
        ...open(),
        items: [
          { id: 'sat', state: 'open', left: null },
          { id: 'sun', state: 'before', left: null },
        ],
      },
    );
    expect(text()).toMatch(/In vendita dal 15 gennaio.*10:00/);
  });

  it('asks nothing when nothing is limited', async () => {
    show({ items: DATES });
    await wait(60);
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(20);
    expect(calls.tokens).toEqual([]);
  });
});

describe('after the purchase', () => {
  it('shows what was bought', async () => {
    answer.complete = {
      ...answer.complete,
      summary: {
        locale: 'it',
        status: 'paid',
        order_number: 'ORD-1',
        currency: 'EUR',
        total_minor: 18_000,
        items: [{ name: 'Sabato', quantity: 2 }],
        answers: [{ label: 'Stesso gruppo?', value: 'Sì' }],
        participants_title: '',
        participants: [{ item: 'Sabato', answers: [{ label: 'Nome', value: 'Anna' }] }],
        bank_transfer: null,
      },
    };
    show({ items: DATES });
    await buy();
    for (const part of [
      'Pagamento ricevuto',
      'ORD-1',
      '× 2',
      'Stesso gruppo?',
      '180,00 €',
      'Partecipante 1',
      'Anna',
    ])
      expect(text()).toContain(part);
  });
});

describe('private test link', () => {
  it('keeps nothing in the browser and saves no abandoned cart', async () => {
    show({ items: DATES, settings: { abandoned_cart: { enabled: true } } }, { test: true });
    expect(text()).toContain(it_.testNotice);
    const store = vi.spyOn(Storage.prototype, 'setItem');
    await buy();
    await wait(1600);
    expect(calls.session[0]?.['session_token']).toBe('');
    expect(calls.leads).toBe(0);
    expect(store.mock.calls.filter(([key]) => key.startsWith('amb_checkout_'))).toEqual([]);
    store.mockRestore();
  });
});
