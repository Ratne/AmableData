// @vitest-environment jsdom
import { h, render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import { WIDGET_STRINGS } from '@amable/forms/strings';
import type { PublicCheckoutConfig, Quote, SelectionInput } from '../src/public';
import { checkoutDefinitionSchema } from '../src/schema';
import { CHECKOUT_STRINGS } from '../src/strings';
import { Checkout } from '../src/widget/Checkout';
import { mount } from '../src/widget/main';
import type { CheckoutApi } from '../src/widget/api';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Preact runs effects after the next frame: waits until `ready` (at most 3 seconds). */
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !ready(); i += 1) await wait(10);
}

const quote = (net: number, tax: number): Quote => ({
  currency: 'EUR',
  lines: [],
  subtotal_minor: net,
  discount_minor: 0,
  tax_minor: tax,
  total_minor: net + tax,
  recurring: null,
  promo: null,
  discounts: [],
});

afterEach(() => {
  render(null, document.body);
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('checkout widget quote', () => {
  it('prices again with the chosen payment method (Managed Payments: CRM taxes only on bank transfers)', async () => {
    const d = checkoutDefinitionSchema.parse({});
    const config = {
      id: 'co_1',
      name: 'Launch',
      tenant: 'acme',
      currency: 'EUR',
      items: [
        {
          id: 'i1',
          kind: 'product',
          name: 'Course',
          description: '',
          image_url: '',
          unit_price_minor: 19_900,
          quantity: 1,
          preselected: true,
          recurring: null,
        },
      ],
      bumps: [],
      fields: [],
      contact: d.contact,
      settings: d.settings,
      style: d.style,
      offers_enabled: false,
      stripe_publishable_key: 'pk_test_quote',
      payments: {
        card: true,
        bank_transfer: true,
        card_flow: 'redirect',
        stripe_methods: d.payments.stripe_methods,
      },
    } as unknown as PublicCheckoutConfig;
    const methods: string[] = [];
    const api = {
      quote: async (_id: string, _selection: SelectionInput, _promo: string, method: string) => {
        methods.push(method);
        return {
          ok: true,
          value: method === 'bank_transfer' ? quote(19_900, 4_378) : quote(19_900, 0),
        };
      },
    } as unknown as CheckoutApi;
    const host = document.createElement('div');
    const paymentHost = document.createElement('div');
    document.body.append(host, paymentHost);
    render(
      h(Checkout, {
        config,
        api,
        strings: CHECKOUT_STRINGS.en,
        fieldStrings: WIDGET_STRINGS.en,
        locale: 'en',
        host,
        paymentHost,
        preview: false,
      }),
      host,
    );
    await until(() => methods.length > 0);
    expect(methods).toEqual(['card']);
    expect(host.textContent).not.toContain('242.78');

    const radios = host.querySelectorAll<HTMLInputElement>('input[name="ac-method"]');
    expect(radios).toHaveLength(2);
    radios[1]?.click();
    await until(() => methods.length > 1 && (host.textContent ?? '').includes('242.78'));
    expect(methods).toEqual(['card', 'bank_transfer']);
    expect(host.textContent).toContain('242.78');
  });

  it('removes the bootstrap loading status after mounting the checkout', async () => {
    const d = checkoutDefinitionSchema.parse({ settings: { billing_enabled: true } });
    const config = {
      id: 'co_loading',
      name: 'Checkout',
      tenant: 'acme',
      currency: 'EUR',
      items: [
        {
          id: 'i1',
          kind: 'product',
          name: 'Course',
          description: '',
          image_url: '',
          unit_price_minor: 19_900,
          quantity: 1,
          preselected: true,
          recurring: null,
        },
      ],
      bumps: [],
      fields: [],
      contact: d.contact,
      settings: d.settings,
      style: d.style,
      offers_enabled: false,
      stripe_publishable_key: null,
      payments: {
        card: false,
        bank_transfer: true,
        card_flow: 'redirect',
        stripe_methods: d.payments.stripe_methods,
      },
    } as unknown as PublicCheckoutConfig;
    const host = document.createElement('div');
    const paymentHost = document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = '<p role="status">Loading checkout…</p>';
    document.body.append(host, paymentHost);

    mount(host, config, {
      preview: true,
      strings: CHECKOUT_STRINGS.en,
      fieldStrings: WIDGET_STRINGS.en,
    });
    await wait(10);

    expect(host.shadowRoot?.querySelector('[role="status"]')).toBeNull();
    expect(host.shadowRoot?.querySelector('[data-ac-container]')).not.toBeNull();
  });
});
