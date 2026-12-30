import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_STRINGS,
  checkoutDefinitionSchema,
  defaultCheckoutDefinition,
  formatMoney,
  resolveCheckoutLocale,
  sessionPayloadSchema,
  type CheckoutDefinitionInput,
} from '../src/index';
import { buildBundle, renderModule } from '../scripts/build.mjs';

const issues = (input: CheckoutDefinitionInput) => {
  const result = checkoutDefinitionSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('checkout definition', () => {
  it('defaults to an empty, valid checkout', () => {
    const d = defaultCheckoutDefinition();
    expect(d.items).toEqual([]);
    expect(d.settings).toMatchObject({
      promo_codes: true,
      promo_param: 'promo',
      first_offer: '',
      hosted_enabled: true,
    });
    expect(d.contact).toMatchObject({
      name: 'required',
      address: 'hidden',
      address_autocomplete: true,
    });
  });

  it('checks the automatic discounts and the free selection', () => {
    const items = [
      { id: 'a', kind: 'product' as const, ref_id: 'p1' },
      { id: 'b', kind: 'product' as const, ref_id: 'p2' },
      { id: 'm', kind: 'plan' as const, ref_id: 'pl1' },
      { id: 'y', kind: 'plan' as const, ref_id: 'pl2' },
    ];
    expect(
      issues({
        items: items.slice(0, 2),
        settings: { item_selection: 'any' },
        discounts: [
          {
            id: 'd1',
            label: 'Bundle',
            conditions: [{ item_id: 'a' }, { item_id: 'b', min_quantity: 2 }],
            percent_bps: 1000,
          },
        ],
      }),
    ).toEqual([]);
    expect(
      issues({
        items,
        settings: { item_selection: 'one' },
        discounts: [
          {
            id: 'd1',
            label: 'Plan',
            conditions: [{ item_id: 'm' }, { item_id: 'nope' }],
            percent_bps: 1000,
          },
          {
            id: 'd1',
            label: 'Fixed',
            kind: 'fixed',
            conditions: [{ item_id: 'a' }, { item_id: 'a' }],
          },
        ],
      }),
    ).toEqual([
      'discounts.1.id: duplicate discount id',
      'discounts.0.conditions.0.item_id: pick a product of this checkout',
      'discounts.0.conditions.1.item_id: pick a product of this checkout',
      'discounts.1.conditions.1.item_id: duplicate condition item',
      'discounts.1.amount_minor: set the amount',
    ]);
    expect(issues({ items, settings: { item_selection: 'any' } })).toEqual([
      'items: only one subscription plan can be bought at a time (use "pick one")',
    ]);
  });

  it('checks the offer chain and the unique ids', () => {
    expect(
      issues({
        offers: [
          { key: 'up', ref_id: 'p1', title: 'Up', on_decline: 'down' },
          { key: 'down', ref_id: 'p1', title: 'Down' },
        ],
        settings: { first_offer: 'up' },
      }),
    ).toEqual([]);
    expect(issues({ settings: { first_offer: 'missing' } })).toEqual([
      'settings.first_offer: unknown offer',
    ]);
    expect(issues({ offers: [{ key: 'up', ref_id: 'p1', title: 'Up', on_accept: 'up' }] })).toEqual(
      ['offers.0.on_accept: unknown offer'],
    );
    expect(
      issues({
        items: [
          { id: 'a', kind: 'product', ref_id: 'p1' },
          { id: 'a', kind: 'product', ref_id: 'p2' },
        ],
      }),
    ).toEqual(['items.1.id: duplicate item id']);
  });

  it('allows one plan per purchase unless the buyer picks one', () => {
    const plans = [
      { id: 'm', kind: 'plan' as const, ref_id: 'monthly' },
      { id: 'y', kind: 'plan' as const, ref_id: 'yearly' },
    ];
    expect(issues({ items: plans })).toHaveLength(1);
    expect(issues({ items: plans, settings: { item_selection: 'one' } })).toEqual([]);
  });

  it('keeps custom fields off the buyer field keys', () => {
    expect(issues({ fields: [{ id: 'f1', kind: 'text', key: 'email', label: 'Email' }] })).toEqual([
      'fields.0.key: reserved for the buyer fields',
    ]);
  });

  it('rejects CSS injection in the style', () => {
    expect(issues({ style: { primary_color: 'red;} body{display:none' } })).not.toEqual([]);
  });

  it('keeps the two-step checkout off unless enabled', () => {
    expect(
      checkoutDefinitionSchema.parse({ settings: { button_label: 'Buy' } }).settings,
    ).toMatchObject({
      two_step: false,
      continue_label: '',
    });
    expect(
      checkoutDefinitionSchema.parse({
        settings: { two_step: true, continue_label: 'Go to payment' },
      }).settings,
    ).toMatchObject({ two_step: true, continue_label: 'Go to payment' });
    expect(issues({ settings: { two_step: true, continue_label: 'x'.repeat(101) } })).toHaveLength(
      1,
    );
  });
});

describe('session payload', () => {
  it('fills the defaults of a minimal submit', () => {
    const payload = sessionPayloadSchema.parse({ buyer: { email: 'a@example.com' } });
    expect(payload).toMatchObject({
      selection: { items: [], quantities: {}, bumps: [] },
      promo_code: '',
      terms_accepted: false,
      session_token: '',
      buyer: { address: { country: '' } },
    });
  });
});

describe('strings', () => {
  it('covers the same keys in every language', () => {
    expect(Object.keys(CHECKOUT_STRINGS.it).sort()).toEqual(
      Object.keys(CHECKOUT_STRINGS.en).sort(),
    );
  });

  it('picks the locale from the setting or the browser', () => {
    expect(resolveCheckoutLocale('auto', ['de-DE', 'it'])).toBe('it');
    expect(resolveCheckoutLocale('en', ['it'])).toBe('en');
    expect(resolveCheckoutLocale('auto', [])).toBe('en');
  });
});

describe('amounts', () => {
  const digits = (text: string) => text.replace(/[^\d.]/g, '');

  it('follow the decimals of the currency', () => {
    expect(digits(formatMoney(15_000, 'CLP', 'en'))).toBe('15000');
    expect(digits(formatMoney(150_000, 'PYG', 'en'))).toBe('150000');
    expect(digits(formatMoney(1_234_567, 'KWD', 'en'))).toBe('1234.567');
    expect(digits(formatMoney(123_456, 'EUR', 'en'))).toBe('1234.56');
    expect(digits(formatMoney(123_456, 'MXN', 'en'))).toBe('1234.56');
    // Two decimals at the payment provider, none in Intl: cents show only when there are some.
    expect(digits(formatMoney(5_000_000, 'COP', 'en'))).toBe('50000');
    expect(digits(formatMoney(5_000_050, 'COP', 'en'))).toBe('50000.50');
  });
});

describe('widget bundle', () => {
  it('is committed up to date, small and free of zod', async () => {
    const [bundle, live] = await Promise.all([buildBundle(), buildBundle('live')]);
    const generated = readFileSync(join(import.meta.dirname, '../generated/bundle.ts'), 'utf8');
    expect(generated).toBe(renderModule(bundle, live));
    // Landing blocks: no form, no Stripe.
    expect(live.length).toBeLessThan(30_000);
    expect(live).not.toContain('ZodError');
    // Larger than the forms widget: it embeds the form fields (with the phone
    // country selector and its country data) plus the cart, seats, participants, bumps and offers.
    expect(bundle.length).toBeLessThan(110_000);
    expect(bundle).not.toContain('ZodError');
    expect(bundle).toContain('data-amable-checkout');
    expect(bundle).toContain('data-amable-offer');
  });

  it('exposes the offer parts to the page styles and reads the preview flag', async () => {
    const bundle = await buildBundle();
    for (const part of [
      'box',
      'title',
      'price',
      'strike',
      'note',
      'accept',
      'decline',
      'message',
    ]) {
      expect(bundle).toContain(`part:"${part}"`);
    }
    expect(bundle).toContain('data-amable-preview');
    expect(bundle).toContain('data-amable-decline-label');
  });

  it('ships the two-step checkout', async () => {
    const bundle = await buildBundle();
    expect(bundle).toContain('ac-step-hidden');
    expect(CHECKOUT_STRINGS.it.stepContinue).toBe('Continua');
    expect(CHECKOUT_STRINGS.en.stepBack).toContain('your details');
  });
});
