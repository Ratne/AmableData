import { tenantMigrations } from '@amable/db';
import { describe, expect, it } from 'vitest';
import { createSqlBackup } from '../../src/backup/sql-dump';
import { nodeBackupSql } from '../backup/helpers';
import { overrideAuthServices, type AuthServices } from '../../src/auth/services';
import { runRenewalCharges } from '../../src/checkout/renewals';
import type { StripeFetch } from '../../src/commerce/stripe/client';
import { overrideCommerceRuntime } from '../../src/commerce/stripe/runtime';
import { beginOutboundHoldRestore, finishOutboundHoldRestore } from '../../src/crm/outbound-hold';
import type { Env } from '../../src/env';
import {
  signStripePayload,
  verifyStripeSignature,
  WEBHOOK_TOLERANCE_MS,
} from '../../src/commerce/stripe/webhook';
import { commerceWorld, DAY, failure, type CommerceWorld } from '../commerce/helpers';

const BUYER = { email: 'buyer@example.com', given_name: 'Mary', family_name: 'Shelley' };

function connectStripe(w: CommerceWorld, accountId?: string): void {
  w.t.op('stripe.saveAccount', {
    tenantId: 'tenant_test',
    publishableKey: 'pk_test_0123456789abcdef',
    ...(accountId === undefined ? {} : { accountId }),
    secret: { enc: 'enc:secret', hint: 'cdef' },
    webhook: { enc: 'enc:webhook', hint: 'wxyz' },
  });
}

function checkout(w: CommerceWorld, definition: Record<string, unknown>) {
  return w.t.op('checkouts.create', { name: 'Launch', status: 'active', definition });
}

function prepare(
  w: CommerceWorld,
  checkoutId: string,
  token: string,
  payload: Record<string, unknown> = {},
  existing: string | null = null,
) {
  return w.t.op('checkout.prepare', {
    checkoutId,
    payload: { buyer: BUYER, ...payload },
    tokenHash: token,
    fallbackTokenHash: token,
    existingTokenHash: existing,
  });
}

function succeed(
  w: CommerceWorld,
  intentId: string,
  amount: number,
  paymentMethodId: string | null = 'pm_1',
) {
  return w.t.op('checkout.settleIntent', {
    intentId,
    kind: 'payment',
    status: 'succeeded',
    amountReceived: amount,
    customerId: 'cus_1',
    paymentMethodId,
    failureMessage: null,
  });
}

function attach(
  w: CommerceWorld,
  prepared: { sessionId: string; contactId: string; attemptId: string },
  intentId: string,
  kind: 'payment' | 'setup' = 'payment',
) {
  w.t.op('checkout.attachIntent', {
    sessionId: prepared.sessionId,
    attemptId: prepared.attemptId,
    contactId: prepared.contactId,
    customerId: 'cus_1',
    intentKind: kind,
    intentId,
  });
}

describe('stripe webhook signature', () => {
  it('accepts a signed payload within the tolerance and rejects tampering or replays', async () => {
    const secret = 'whsec_test_secret';
    const payload = JSON.stringify({
      id: 'evt_1',
      type: 'payment_intent.succeeded',
      data: { object: {} },
    });
    const now = Date.UTC(2026, 9, 15, 12, 0, 0);
    const t = Math.floor(now / 1000);
    const v1 = await signStripePayload(secret, t, payload);
    expect(await verifyStripeSignature(payload, `t=${String(t)},v1=${v1}`, secret, now)).toBe(true);
    // rotated secrets: any matching v1 is enough
    expect(
      await verifyStripeSignature(payload, `t=${String(t)},v1=deadbeef,v1=${v1}`, secret, now),
    ).toBe(true);
    expect(await verifyStripeSignature(`${payload} `, `t=${String(t)},v1=${v1}`, secret, now)).toBe(
      false,
    );
    expect(
      await verifyStripeSignature(payload, `t=${String(t)},v1=${v1}`, 'whsec_other', now),
    ).toBe(false);
    expect(
      await verifyStripeSignature(
        payload,
        `t=${String(t)},v1=${v1}`,
        secret,
        now + WEBHOOK_TOLERANCE_MS + 1_000,
      ),
    ).toBe(false);
    expect(await verifyStripeSignature(payload, null, secret, now)).toBe(false);
    expect(await verifyStripeSignature(payload, `v1=${v1}`, secret, now)).toBe(false);
  });
});

describe('checkout sessions', () => {
  it('sends the two-step option to the widget, off by default', () => {
    const w = commerceWorld();
    const items = [{ id: 'i1', kind: 'product', ref_id: w.course }];
    const plain = checkout(w, { items });
    expect(w.t.op('checkout.public', { checkoutId: plain.id }).config.settings).toMatchObject({
      two_step: false,
      continue_label: '',
    });
    const stepped = checkout(w, {
      items,
      settings: { two_step: true, continue_label: 'Go to payment' },
    });
    expect(w.t.op('checkout.public', { checkoutId: stepped.id }).config.settings).toMatchObject({
      two_step: true,
      continue_label: 'Go to payment',
    });
  });

  it('saves the second address line unless the checkout hides it', () => {
    const w = commerceWorld();
    connectStripe(w);
    const items = [{ id: 'i1', kind: 'product', ref_id: w.course }];
    const buy = (contact: Record<string, unknown>, token: string, old = false) => {
      const c = checkout(w, { items, contact: { address: 'required', ...contact } });
      if (old) {
        // Saved before the option existed.
        w.t.db.run(
          `UPDATE crm_checkouts SET definition = json_remove(definition, '$.contact.address_line2') WHERE id = ?`,
          c.id,
        );
        expect(w.t.op('checkouts.get', { id: c.id }).definition).toMatchObject({
          contact: { address_line2: 'optional' },
        });
      }
      expect(w.t.op('checkout.public', { checkoutId: c.id }).config.contact.address_line2).toBe(
        contact['address_line2'] ?? 'optional',
      );
      const { contactId } = prepare(w, c.id, token, {
        buyer: {
          ...BUYER,
          email: `${token}@example.com`,
          address: {
            line1: 'Via Roma 1',
            line2: 'Scala B',
            city: 'Roma',
            postal_code: '00100',
            country: 'IT',
          },
        },
      });
      return w.t.op('contacts.get', { id: contactId }).addresses.map((x) => [x.line1, x.line2]);
    };
    expect(buy({ address_line2: 'optional' }, 'line2-optional')).toEqual([
      ['Via Roma 1', 'Scala B'],
    ]);
    expect(buy({}, 'line2-absent', true)).toEqual([['Via Roma 1', 'Scala B']]);
    expect(buy({ address_line2: 'hidden' }, 'line2-hidden')).toEqual([['Via Roma 1', null]]);
    expect(failure(() => checkout(w, { items, contact: { address_line2: 'required' } })).code).toBe(
      'validation_failed',
    );
  });

  it('refuses to sell before Stripe is connected', () => {
    const w = commerceWorld();
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    expect(failure(() => prepare(w, c.id, 'h1')).code).toBe('conflict');
  });

  it('requires Fatture in Cloud payment mappings before a billed checkout can charge', () => {
    const w = commerceWorld();
    connectStripe(w);
    const publish = (revision: string, payments: Record<string, unknown>) =>
      w.t.op('fic.config.publish', {
        appId: 'fattureincloud',
        revision,
        companyId: 123,
        config: {
          payments,
          vat: {
            IT: { type_id: 1, rate_bps: 2200, nature: '' },
            DE: { type_id: 3, rate_bps: 1900, nature: '' },
            EU_B2B: { type_id: 4, rate_bps: 0, nature: 'N4' },
          },
          template: null,
          auto_send_sdi: false,
        },
      });
    publish('00000000-0000-4000-8000-000000000001', {});
    const c = checkout(w, {
      items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
      settings: { billing_enabled: true },
    });
    const payload = {
      buyer: {
        ...BUYER,
        address: { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' },
      },
      billing: { customer_type: 'private' as const, tax_code: 'RSSMRA80A01H501U' },
    };
    const error = failure(() =>
      w.t.op('checkout.prepare', {
        checkoutId: c.id,
        payload,
        tokenHash: 'billing-h1',
        fallbackTokenHash: 'billing-h1',
        existingTokenHash: null,
        billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
      }),
    );
    expect(error.code).toBe('conflict');
    expect(error.message).toContain('payment mappings are incomplete');

    const mapping = { method: 1, account: 1, code: 'MP08' };
    publish('00000000-0000-4000-8000-000000000002', {
      card: mapping,
      paypal: mapping,
      direct_debit: mapping,
      other: mapping,
    });
    expect(
      w.t.op('checkout.prepare', {
        checkoutId: c.id,
        payload: { ...payload, session_token: 'A'.repeat(43) },
        tokenHash: 'billing-h2',
        fallbackTokenHash: 'billing-h2',
        existingTokenHash: null,
        billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
      }),
    ).toMatchObject({ intentKind: 'payment' });

    const euBusiness = w.t.op('checkout.prepare', {
      checkoutId: c.id,
      payload: {
        buyer: {
          ...BUYER,
          address: { line1: 'Hauptstrasse 1', city: 'Berlin', postal_code: '10115', country: 'DE' },
        },
        billing: {
          customer_type: 'business',
          company_name: 'Example GmbH',
          vat_number: 'FR12345678901',
          vat_country: 'FR',
        },
      },
      tokenHash: 'billing-eu-fr-vat',
      fallbackTokenHash: 'billing-eu-fr-vat',
      existingTokenHash: null,
      billingPrivateData: { adKey: 'key', ciphertext: 'encrypted-eu' },
    });
    expect(euBusiness).toMatchObject({ intentKind: 'payment' });

    const invalidVatCountry = failure(() =>
      w.t.op('checkout.prepare', {
        checkoutId: c.id,
        payload: {
          buyer: {
            ...BUYER,
            address: {
              line1: 'Hauptstrasse 1',
              city: 'Berlin',
              postal_code: '10115',
              country: 'DE',
            },
          },
          billing: {
            customer_type: 'business',
            company_name: 'Example GmbH',
            vat_number: 'FR12345678901',
            vat_country: 'US',
          },
        },
        tokenHash: 'billing-invalid-vat-country',
        fallbackTokenHash: 'billing-invalid-vat-country',
        existingTokenHash: null,
        billingPrivateData: { adKey: 'key', ciphertext: 'encrypted-invalid' },
      }),
    );
    expect(invalidVatCountry.code).toBe('validation_failed');
  });

  it('blocks a billed checkout before charging products with mixed VAT classes', () => {
    const w = commerceWorld();
    connectStripe(w);
    const mapping = { method: 1, account: 1, code: 'MP08' };
    w.t.op('fic.config.publish', {
      appId: 'fattureincloud',
      revision: '00000000-0000-4000-8000-000000000081',
      companyId: 123,
      config: {
        payments: { card: mapping, paypal: mapping, direct_debit: mapping, other: mapping },
        vat: {
          IT: { type_id: 1, rate_bps: 2200, nature: '' },
          DE: { type_id: 3, rate_bps: 1900, nature: '' },
          EU_B2B: { type_id: 4, rate_bps: 0, nature: 'N4' },
        },
        template: null,
        auto_send_sdi: false,
      },
    });
    const c = checkout(w, {
      items: [
        { id: 'course', kind: 'product', ref_id: w.course },
        { id: 'mug', kind: 'product', ref_id: w.mug },
      ],
      settings: { billing_enabled: true },
    });

    const error = failure(() =>
      w.t.op('checkout.prepare', {
        checkoutId: c.id,
        payload: {
          buyer: {
            ...BUYER,
            address: { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' },
          },
          billing: { customer_type: 'private', tax_code: 'RSSMRA80A01H501U' },
        },
        tokenHash: 'mixed-vat-classes',
        fallbackTokenHash: 'mixed-vat-classes',
        existingTokenHash: null,
        billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
      }),
    );

    expect(error.code).toBe('conflict');
    expect(error.message).toContain('one product VAT class');
    expect(w.t.db.all('SELECT id FROM crm_orders')).toEqual([]);

    const euBusinessError = failure(() =>
      w.t.op('checkout.prepare', {
        checkoutId: c.id,
        payload: {
          buyer: {
            ...BUYER,
            address: {
              line1: 'Hauptstrasse 1',
              city: 'Berlin',
              postal_code: '10115',
              country: 'DE',
            },
          },
          billing: {
            customer_type: 'business',
            company_name: 'Example GmbH',
            vat_number: 'DE123456789',
            vat_country: 'DE',
          },
        },
        tokenHash: 'mixed-vat-eu-business',
        fallbackTokenHash: 'mixed-vat-eu-business',
        existingTokenHash: null,
        billingPrivateData: { adKey: 'key', ciphertext: 'encrypted-eu' },
      }),
    );
    expect(euBusinessError.code).toBe('conflict');
    expect(euBusinessError.message).toContain('one product VAT class');
    expect(w.t.db.all('SELECT id FROM crm_orders')).toEqual([]);
  });

  it('records and queues the full captured amount when Stripe collects more than the checkout balance', () => {
    const w = commerceWorld();
    connectStripe(w);
    const mapping = { method: 1, account: 1, code: 'MP08' };
    w.t.op('fic.config.publish', {
      appId: 'fattureincloud',
      revision: '00000000-0000-4000-8000-000000000005',
      companyId: 123,
      config: {
        payments: { card: mapping, paypal: mapping, direct_debit: mapping, other: mapping },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    });
    const c = checkout(w, {
      items: [{ id: 'item', kind: 'product', ref_id: w.course }],
      settings: { billing_enabled: true },
    });
    const prepared = w.t.op('checkout.prepare', {
      checkoutId: c.id,
      payload: {
        buyer: {
          ...BUYER,
          address: { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' },
        },
        billing: { customer_type: 'private', tax_code: 'RSSMRA80A01H501U' },
      },
      tokenHash: 'over-collected',
      fallbackTokenHash: 'over-collected',
      existingTokenHash: null,
      billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
    });
    const capturedAmount = prepared.amountMinor + 731;
    attach(w, prepared, 'pi_over_collected');

    succeed(w, 'pi_over_collected', capturedAmount);

    expect(
      w.t.db.all<{ amount_minor: number }>(
        'SELECT amount_minor FROM crm_payments WHERE transaction_id = ?',
        'pi_over_collected',
      ),
    ).toEqual([{ amount_minor: capturedAmount }]);
    expect(
      w.t.db.all<{ amount_minor: number }>(
        `SELECT amount_minor FROM crm_fic_documents
       WHERE payment_id = (SELECT id FROM crm_payments WHERE transaction_id = ?) AND kind = 'invoice'`,
        'pi_over_collected',
      ),
    ).toEqual([{ amount_minor: capturedAmount }]);
  });

  it('keeps the fixed gross price when billing is enabled on an open checkout draft', () => {
    const w = commerceWorld();
    connectStripe(w);
    const payment = { method: 1, account: 1, code: 'MP08' };
    w.t.op('fic.config.publish', {
      appId: 'fattureincloud',
      revision: '00000000-0000-4000-8000-000000000003',
      companyId: 123,
      config: {
        payments: {
          card: payment,
          paypal: payment,
          direct_debit: payment,
          other: payment,
        },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    });
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    const first = prepare(w, c.id, 'gross-first');
    expect(w.t.op('orders.get', { id: first.orderId ?? '' })).toMatchObject({
      total_minor: 24_278,
      prices_include_vat: false,
    });
    attach(w, first, 'pi_gross');

    const current = w.t.op('checkouts.get', { id: c.id });
    const settings = current.definition['settings'] as Record<string, unknown>;
    w.t.op('checkouts.update', {
      id: c.id,
      data: {
        definition: {
          ...current.definition,
          settings: { ...settings, billing_enabled: true },
        },
      },
    });
    const repriced = w.t.op('checkout.prepare', {
      checkoutId: c.id,
      payload: {
        buyer: {
          ...BUYER,
          address: { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' },
        },
        billing: { customer_type: 'private', tax_code: 'RSSMRA80A01H501U' },
      },
      tokenHash: 'gross-retry',
      fallbackTokenHash: 'gross-retry',
      existingTokenHash: 'gross-first',
      billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
    });
    const order = w.t.op('orders.get', { id: repriced.orderId ?? '' });
    expect(order).toMatchObject({
      total_minor: 19_900,
      tax_minor: 3_589,
      prices_include_vat: true,
    });
    expect(repriced.amountMinor).toBe(19_900);
  });

  it('keeps the prepared billing mode on a subscription when checkout billing is later disabled', () => {
    const w = commerceWorld();
    connectStripe(w);
    const payment = { method: 1, account: 1, code: 'MP08' };
    w.t.op('fic.config.publish', {
      appId: 'fattureincloud',
      revision: '00000000-0000-4000-8000-000000000004',
      companyId: 123,
      config: {
        payments: { card: payment, paypal: payment, direct_debit: payment, other: payment },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    });
    const c = checkout(w, {
      items: [{ id: 'plan', kind: 'plan', ref_id: w.monthly }],
      settings: { billing_enabled: true },
    });
    const prepared = w.t.op('checkout.prepare', {
      checkoutId: c.id,
      payload: {
        buyer: {
          ...BUYER,
          address: { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' },
        },
        billing: { customer_type: 'private', tax_code: 'RSSMRA80A01H501U' },
      },
      tokenHash: 'gross-subscription',
      fallbackTokenHash: 'gross-subscription',
      existingTokenHash: null,
      billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
    });
    const current = w.t.op('checkouts.get', { id: c.id });
    const settings = current.definition['settings'] as Record<string, unknown>;
    w.t.op('checkouts.update', {
      id: c.id,
      data: {
        definition: { ...current.definition, settings: { ...settings, billing_enabled: false } },
      },
    });
    attach(w, prepared, 'pi_gross_subscription');
    succeed(w, 'pi_gross_subscription', prepared.amountMinor);

    expect(
      w.t.db.all<{ prices_include_vat: number }>(
        'SELECT prices_include_vat FROM crm_subscriptions WHERE id = ?',
        w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data[0]?.id ??
          '',
      ),
    ).toEqual([{ prices_include_vat: 1 }]);
  });

  it('drafts the order with bumps, promo and attribution, and settles it once', () => {
    const w = commerceWorld();
    connectStripe(w);
    w.t.op('promoCodes.create', { code: 'save10', kind: 'percent', percent_bps: 1000 });
    const c = checkout(w, {
      items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
      bumps: [{ id: 'b1', product_id: w.mug, title: 'Add a mug' }],
    });
    const prepared = prepare(w, c.id, 'h1', {
      selection: { bumps: ['b1'] },
      promo_code: 'SAVE10',
      tracking: { utm_source: 'newsletter', utm_campaign: 'launch', ignored: 'x' },
    });
    expect(prepared).toMatchObject({
      reused: false,
      intentKind: 'payment',
      save: false,
      currency: 'EUR',
    });
    const draft = w.t.op('orders.get', { id: prepared.orderId ?? '' });
    expect(draft).toMatchObject({
      status: 'draft',
      source: 'checkout',
      checkout_id: c.id,
      promo_code: 'SAVE10',
      discount_minor: 2_115,
      attribution: { utm_source: 'newsletter', utm_campaign: 'launch' },
    });
    // The bump headline is shown on the page; the order line keeps the product name.
    expect(draft.items.map((i) => i.name)).toEqual(['Analytics Course', 'Mug']);
    expect(w.t.op('checkout.public', { checkoutId: c.id }).config.bumps[0]).toMatchObject({
      title: 'Add a mug',
      unit_price_minor: 1_250,
    });
    expect(prepared.amountMinor).toBe(draft.total_minor);
    const contact = w.t.op('contacts.get', { id: prepared.contactId });
    expect(contact).toMatchObject({ source_type: 'checkout' });

    attach(w, prepared, 'pi_1');
    // A retry with the session token keeps the same session and draft.
    const retry = prepare(
      w,
      c.id,
      'h2',
      { selection: { bumps: ['b1'] }, promo_code: 'SAVE10' },
      'h1',
    );
    expect(retry).toMatchObject({
      reused: true,
      sessionId: prepared.sessionId,
      orderId: prepared.orderId,
    });

    // The browser and the webhook both report the payment.
    succeed(w, 'pi_1', prepared.amountMinor, null);
    succeed(w, 'pi_1', prepared.amountMinor, null);
    const paid = w.t.op('orders.get', { id: prepared.orderId ?? '' });
    expect(paid).toMatchObject({ status: 'paid', paid_minor: prepared.amountMinor });
    expect(w.t.op('checkout.completion', { tokenHash: 'h1' })).toMatchObject({
      status: 'paid',
      order_number: paid.number,
      next: { kind: 'thank_you', url: null },
    });
    // Paid sessions cannot be reopened.
    expect(failure(() => prepare(w, c.id, 'h3', {}, 'h1')).code).toBe('conflict');

    // Refunds made in Stripe are recorded by individual refund ID.
    const refund = (refundId: string, amount: number) =>
      w.t.op('stripe.event', {
        type: 'refund',
        refundId,
        paymentIntentId: 'pi_1',
        amountMinor: amount,
        status: 'succeeded',
        reason: 'Refunded in Stripe',
      });
    expect(refund('re_1', 1_000)).toEqual({ handled: true });
    refund('re_1', 1_000);
    expect(w.t.op('orders.get', { id: paid.id }).refunded_minor).toBe(1_000);
    refund('re_2', paid.total_minor - 1_000);
    expect(w.t.op('orders.get', { id: paid.id })).toMatchObject({
      status: 'refunded',
      refunded_minor: paid.total_minor,
    });
  });

  it('keeps the session open with the error after a declined card', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    w.t.op('checkout.settleIntent', {
      intentId: 'pi_1',
      kind: 'payment',
      status: 'requires_payment_method',
      amountReceived: 0,
      customerId: 'cus_1',
      paymentMethodId: null,
      failureMessage: 'Your card was declined.',
    });
    expect(w.t.op('checkout.completion', { tokenHash: 'h1' })).toMatchObject({
      status: 'failed',
      message: 'Your card was declined.',
    });
    expect(prepare(w, c.id, 'h2', {}, 'h1')).toMatchObject({ reused: true, intentId: 'pi_1' });
  });

  it('records a zero-value order for a free trial without issuing an invoice', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'plan', ref_id: w.trialPlan }] });
    const prepared = prepare(w, c.id, 'h1');
    expect(prepared).toMatchObject({
      intentKind: 'setup',
      save: true,
      amountMinor: 0,
    });
    expect(prepared.orderId).not.toBeNull();
    expect(w.t.op('orders.get', { id: prepared.orderId ?? '' })).toMatchObject({
      status: 'draft',
      total_minor: 0,
      items: [{ total_minor: 0 }],
    });
    attach(w, prepared, 'seti_1', 'setup');
    w.t.op('checkout.settleIntent', {
      intentId: 'seti_1',
      kind: 'setup',
      status: 'succeeded',
      amountReceived: 0,
      customerId: 'cus_1',
      paymentMethodId: 'pm_1',
      failureMessage: null,
    });
    const subs = w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data;
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ status: 'trialing', autopay: true });
    expect(w.t.op('orders.get', { id: prepared.orderId ?? '' })).toMatchObject({
      status: 'paid',
      total_minor: 0,
      paid_minor: 0,
    });
    expect(w.t.op('invoices.list', { limit: 10 }).data).toEqual([]);
  });

  it('records a fully discounted zero-value checkout without issuing an invoice', () => {
    const w = commerceWorld();
    connectStripe(w);
    w.t.op('promoCodes.create', { code: 'FREE100', kind: 'percent', percent_bps: 10_000 });
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    const prepared = prepare(w, c.id, 'free100', { promo_code: 'FREE100' });
    expect(prepared).toMatchObject({ amountMinor: 0, intentKind: 'none' });
    expect(prepared.orderId).not.toBeNull();
    expect(
      failure(() =>
        w.t.op('checkout.settleFree', {
          sessionId: prepared.sessionId,
          attemptId: 'stale-attempt',
          contactId: prepared.contactId,
          customerId: null,
        }),
      ).code,
    ).toBe('conflict');
    w.t.op('checkout.settleFree', {
      sessionId: prepared.sessionId,
      attemptId: prepared.attemptId,
      contactId: prepared.contactId,
      customerId: null,
    });

    expect(w.t.op('orders.get', { id: prepared.orderId ?? '' })).toMatchObject({
      status: 'paid',
      total_minor: 0,
      paid_minor: 0,
    });
    expect(w.t.op('invoices.list', { limit: 10 }).data).toEqual([]);
  });

  it('does not issue a Fatture in Cloud invoice for a billed 100% discounted checkout', () => {
    const w = commerceWorld();
    connectStripe(w);
    const mapping = { method: 1, account: 1, code: 'MP08' };
    w.t.op('fic.config.publish', {
      appId: 'fattureincloud',
      revision: '00000000-0000-4000-8000-000000000091',
      companyId: 123,
      config: {
        payments: { card: mapping, paypal: mapping, direct_debit: mapping, other: mapping },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    });
    w.t.op('promoCodes.create', { code: 'FREE100', kind: 'percent', percent_bps: 10_000 });
    const c = checkout(w, {
      items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
      settings: { billing_enabled: true },
    });
    const prepared = w.t.op('checkout.prepare', {
      checkoutId: c.id,
      payload: {
        buyer: {
          ...BUYER,
          address: { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' },
        },
        billing: { customer_type: 'private', tax_code: 'RSSMRA80A01H501U' },
        promo_code: 'FREE100',
      },
      tokenHash: 'fic-free100',
      fallbackTokenHash: 'fic-free100',
      existingTokenHash: null,
      billingPrivateData: { adKey: 'key', ciphertext: 'encrypted' },
    });
    expect(prepared).toMatchObject({ amountMinor: 0, intentKind: 'none' });
    expect(prepared.orderId).not.toBeNull();

    w.t.op('checkout.settleFree', {
      sessionId: prepared.sessionId,
      attemptId: prepared.attemptId,
      contactId: prepared.contactId,
      customerId: null,
    });

    expect(
      w.t.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_fic_order_profiles WHERE order_id = ?',
        prepared.orderId,
      ),
    ).toEqual([{ count: 1 }]);
    expect(
      w.t.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_fic_documents WHERE order_id = ?',
        prepared.orderId,
      ),
    ).toEqual([{ count: 0 }]);
  });
});

describe('refunds through Stripe', () => {
  function enableFicBilling(w: CommerceWorld, orderId: string): void {
    const revision = crypto.randomUUID();
    w.t.db.run(
      `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
       VALUES (?, 123, '{"payments":{},"vat":{},"template":null,"auto_send_sdi":false}', ?)`,
      revision,
      w.t.clock.now,
    );
    w.t.db.run(
      `INSERT INTO crm_fic_order_profiles (order_id, config_revision, tax_country, customer_type, created_at)
       VALUES (?, ?, 'IT', 'private', ?)`,
      orderId,
      revision,
      w.t.clock.now,
    );
  }

  function paidOrder() {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor, null);
    const orderId = prepared.orderId ?? '';
    return { w, orderId, total: prepared.amountMinor };
  }
  const sync = (
    w: CommerceWorld,
    refundId: string,
    amountMinor: number,
    status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled' = 'succeeded',
    reason: string | null = 'Damaged',
    idempotencyKey: string | null = null,
    paymentIntentId = 'pi_1',
  ) =>
    w.t.op('stripe.refundSync', {
      refundId,
      paymentIntentId,
      amountMinor,
      status,
      reason,
      idempotencyKey,
    });
  const webhook = (
    w: CommerceWorld,
    refundId: string,
    amountMinor: number,
    status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled' = 'succeeded',
    requestKey: string | null = null,
  ) =>
    w.t.op('stripe.event', {
      type: 'refund',
      refundId,
      paymentIntentId: 'pi_1',
      amountMinor,
      status,
      reason: 'Damaged',
      requestKey,
    });

  it('plans a partial or full refund on the Stripe payment', () => {
    const { w, orderId, total } = paidOrder();
    const full = w.t.op('stripe.refundPlan', { orderId, paymentId: null, amountMinor: null });
    expect(full.parts).toEqual([
      expect.objectContaining({ paymentIntentId: 'pi_1', amountMinor: total, refundedMinor: 0 }),
    ]);
    expect(
      w.t.op('stripe.refundPlan', { orderId, paymentId: null, amountMinor: 1_000 }).parts[0]
        ?.amountMinor,
    ).toBe(1_000);
    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', { orderId, paymentId: null, amountMinor: total + 1 }),
      ).code,
    ).toBe('validation_failed');
  });

  it('pins a Stripe refund plan to the request key after a webhook changes refunded totals', () => {
    const { w, orderId } = paidOrder();
    const request = {
      orderId,
      paymentId: null,
      amountMinor: 2_000,
      idempotencyKey: '00000000-0000-4000-8000-000000000011',
      reason: 'Damaged',
    };
    const first = w.t.op('stripe.refundPlan', request);
    expect(first.parts).toEqual([
      expect.objectContaining({ paymentIntentId: 'pi_1', amountMinor: 2_000, refundedMinor: 0 }),
    ]);

    sync(w, 're_lost_response', 2_000);
    expect(w.t.op('orders.get', { id: orderId }).refunded_minor).toBe(2_000);
    expect(w.t.op('stripe.refundPlan', request).parts).toEqual(first.parts);
    expect(
      failure(() => w.t.op('stripe.refundPlan', { ...request, amountMinor: 1_000 })).code,
    ).toBe('conflict');
  });

  it('rejects a confirmed Stripe refund when the refundable balance changed', () => {
    const w = commerceWorld();
    connectStripe(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 4_000, method: 'card', transaction_id: 'pi_first' },
    });
    const request = {
      orderId: order.id,
      paymentId: null,
      amountMinor: 4_000,
      expectedRefundableMinor: 4_000,
      idempotencyKey: '00000000-0000-4000-8000-000000000022',
      reason: null,
    };
    const first = w.t.op('stripe.refundPlan', request);

    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 6_000, method: 'card', transaction_id: 'pi_second' },
    });
    expect(w.t.op('stripe.refundPlan', request).parts).toEqual(first.parts);
    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', {
          ...request,
          idempotencyKey: '00000000-0000-4000-8000-000000000023',
        }),
      ).code,
    ).toBe('conflict');
  });

  it('reserves the balance of a Stripe refund request before another request can plan it', () => {
    const { w, orderId, total } = paidOrder();
    const first = {
      orderId,
      paymentId: null,
      amountMinor: 4_000,
      expectedRefundableMinor: total,
      idempotencyKey: '00000000-0000-4000-8000-000000000025',
      reason: null,
    };
    const plan = w.t.op('stripe.refundPlan', first);
    expect(
      w.t.op('stripe.refundPartStart', {
        idempotencyKey: first.idempotencyKey,
        paymentId: plan.parts[0]!.paymentId,
      }).action,
    ).toBe('submit');

    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', {
          ...first,
          amountMinor: total - 3_999,
          idempotencyKey: '00000000-0000-4000-8000-000000000026',
        }),
      ).code,
    ).toBe('validation_failed');
    expect(
      w.t
        .op('stripe.refundPlan', {
          ...first,
          amountMinor: total - 4_000,
          idempotencyKey: '00000000-0000-4000-8000-000000000027',
        })
        .parts.reduce((sum, part) => sum + part.amountMinor, 0),
    ).toBe(total - 4_000);
  });

  it('allocates distinct in-flight requests to different Stripe payments', () => {
    const w = commerceWorld();
    connectStripe(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_old' },
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_new' },
    });
    const first = w.t.op('stripe.refundPlan', {
      orderId: order.id,
      paymentId: null,
      amountMinor: 5_000,
      idempotencyKey: '00000000-0000-4000-8000-000000000028',
    });
    expect(first.parts[0]?.paymentIntentId).toBe('pi_new');
    w.t.op('stripe.refundPartStart', {
      idempotencyKey: '00000000-0000-4000-8000-000000000028',
      paymentId: first.parts[0]!.paymentId,
    });
    const second = w.t.op('stripe.refundPlan', {
      orderId: order.id,
      paymentId: null,
      amountMinor: 5_000,
      idempotencyKey: '00000000-0000-4000-8000-000000000029',
    });
    expect(second.parts[0]?.paymentIntentId).toBe('pi_old');
    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', {
          orderId: order.id,
          paymentId: null,
          amountMinor: 1,
          idempotencyKey: '00000000-0000-4000-8000-000000000030',
        }),
      ).code,
    ).toBe('conflict');
  });

  it('keeps pending Stripe reservations unavailable to a manual refund', () => {
    const w = commerceWorld();
    connectStripe(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 10_000, method: 'card', transaction_id: 'pi_reserved' },
    });
    const requestKey = '00000000-0000-4000-8000-000000000031';
    const plan = w.t.op('stripe.refundPlan', {
      orderId: order.id,
      paymentId: null,
      amountMinor: 6_000,
      expectedRefundableMinor: 10_000,
      idempotencyKey: requestKey,
    });
    w.t.op('stripe.refundPartStart', {
      idempotencyKey: requestKey,
      paymentId: plan.parts[0]!.paymentId,
    });
    expect(
      failure(() =>
        w.t.op('refunds.record', {
          orderId: order.id,
          data: { amount_minor: 5_000, expected_refundable_minor: 10_000 },
        }),
      ).code,
    ).toBe('validation_failed');
    expect(
      w.t.op('refunds.record', {
        orderId: order.id,
        data: {
          amount_minor: 4_000,
          expected_refundable_minor: 10_000,
          idempotency_key: '00000000-0000-4000-8000-000000000032',
        },
      }).amount_minor,
    ).toBe(4_000);
    expect(
      sync(w, 're_reserved', 6_000, 'succeeded', 'Damaged', requestKey, 'pi_reserved').refund
        ?.amount_minor,
    ).toBe(6_000);
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(10_000);
  });

  it('does not replace a pending Stripe refund with a different refund ID or amount', () => {
    const w = commerceWorld();
    connectStripe(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 10_000, method: 'card', transaction_id: 'pi_identity' },
    });
    const requestKey = '00000000-0000-4000-8000-000000000034';
    const plan = w.t.op('stripe.refundPlan', {
      orderId: order.id,
      paymentId: null,
      amountMinor: 6_000,
      expectedRefundableMinor: 10_000,
      idempotencyKey: requestKey,
    });
    const paymentId = plan.parts[0]!.paymentId;
    w.t.op('stripe.refundPartStart', { idempotencyKey: requestKey, paymentId });
    w.t.op('stripe.event', {
      type: 'refund',
      refundId: 're_original',
      paymentIntentId: 'pi_identity',
      amountMinor: 6_000,
      status: 'pending',
      reason: null,
      requestKey,
    });

    expect(
      failure(() =>
        w.t.op('stripe.refundSync', {
          refundId: null,
          paymentIntentId: 'pi_identity',
          amountMinor: 6_000,
          status: 'failed',
          reason: null,
          idempotencyKey: requestKey,
        }),
      ).code,
    ).toBe('conflict');

    expect(
      failure(() =>
        w.t.op('stripe.event', {
          type: 'refund',
          refundId: 're_different',
          paymentIntentId: 'pi_identity',
          amountMinor: 1_000,
          status: 'succeeded',
          reason: null,
          requestKey,
        }),
      ).code,
    ).toBe('conflict');
    const pending = w.t.op('stripe.refundPartStart', { idempotencyKey: requestKey, paymentId });
    expect(pending).toMatchObject({
      action: 'retrieve',
      part: { refundId: 're_original', amountMinor: 6_000 },
    });
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(0);

    expect(
      sync(w, 're_original', 6_000, 'succeeded', null, requestKey, 'pi_identity').refund,
    ).toMatchObject({ amount_minor: 6_000, transaction_id: 'stripe:re_original' });
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(6_000);
  });

  it('rejects a Stripe refund id already recorded against another payment', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_refund_owner' },
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_refund_other' },
    });
    w.t.op('stripe.event', {
      type: 'refund',
      refundId: 're_shared',
      paymentIntentId: 'pi_refund_owner',
      amountMinor: 2_500,
      status: 'succeeded',
      reason: null,
    });

    expect(
      failure(() =>
        w.t.op('stripe.event', {
          type: 'refund',
          refundId: 're_shared',
          paymentIntentId: 'pi_refund_other',
          amountMinor: 2_500,
          status: 'succeeded',
          reason: null,
        }),
      ).code,
    ).toBe('conflict');
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(2_500);
  });

  it('holds legacy refund reconciliation when the saved cumulative total exceeds Stripe history', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    const payment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 10_000, method: 'card', transaction_id: 'pi_legacy_short' },
    });
    w.t.op('refunds.record', {
      orderId: order.id,
      data: {
        amount_minor: 2_000,
        payment_id: payment.id,
        transaction_id: 'stripe:ch_legacy_short:2000',
      },
    });

    expect(
      failure(() =>
        w.t.op('stripe.refundSync', {
          refundId: 're_short',
          paymentIntentId: 'pi_legacy_short',
          chargeId: 'ch_legacy_short',
          cumulativeAmountMinor: 1_000,
          providerTotalAmountMinor: 1_000,
          amountMinor: 1_000,
          status: 'succeeded',
          reason: null,
        }),
      ).code,
    ).toBe('conflict');
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(2_000);
  });

  it('validates every legacy refund boundary even when the newest marker matches', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    const payment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 10_000, method: 'card', transaction_id: 'pi_legacy_boundary' },
    });
    w.t.op('refunds.record', {
      orderId: order.id,
      data: {
        amount_minor: 1_500,
        payment_id: payment.id,
        transaction_id: 'stripe:ch_legacy_boundary:1500',
      },
    });
    w.t.op('refunds.record', {
      orderId: order.id,
      data: {
        amount_minor: 500,
        payment_id: payment.id,
        transaction_id: 'stripe:ch_legacy_boundary:2000',
      },
    });

    expect(
      failure(() =>
        w.t.op('stripe.event', {
          type: 'refund_history',
          chargeId: 'ch_legacy_boundary',
          paymentIntentId: 'pi_legacy_boundary',
          currency: 'EUR',
          refunds: [
            {
              refundId: 're_boundary_1',
              chargeId: 'ch_legacy_boundary',
              paymentIntentId: 'pi_legacy_boundary',
              currency: 'EUR',
              amountMinor: 1_000,
              status: 'succeeded',
              reason: null,
              requestKey: null,
            },
            {
              refundId: 're_boundary_2',
              chargeId: 'ch_legacy_boundary',
              paymentIntentId: 'pi_legacy_boundary',
              currency: 'EUR',
              amountMinor: 1_000,
              status: 'succeeded',
              reason: null,
              requestKey: null,
            },
            {
              refundId: 're_boundary_3',
              chargeId: 'ch_legacy_boundary',
              paymentIntentId: 'pi_legacy_boundary',
              currency: 'EUR',
              amountMinor: 1_000,
              status: 'succeeded',
              reason: null,
              requestKey: null,
            },
          ],
        }),
      ).code,
    ).toBe('conflict');
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(2_000);
  });

  it('holds a legacy marker whose recorded amount does not match its cumulative total', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    const payment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 10_000, method: 'card', transaction_id: 'pi_legacy_amount' },
    });
    w.t.op('refunds.record', {
      orderId: order.id,
      data: {
        amount_minor: 500,
        payment_id: payment.id,
        transaction_id: 'stripe:ch_legacy_amount:2000',
      },
    });

    expect(
      failure(() =>
        w.t.op('stripe.event', {
          type: 'refund_history',
          chargeId: 'ch_legacy_amount',
          paymentIntentId: 'pi_legacy_amount',
          currency: 'EUR',
          refunds: [
            {
              refundId: 're_legacy_amount',
              chargeId: 'ch_legacy_amount',
              paymentIntentId: 'pi_legacy_amount',
              currency: 'EUR',
              amountMinor: 2_000,
              status: 'succeeded',
              reason: null,
              requestKey: null,
            },
          ],
        }),
      ).code,
    ).toBe('conflict');
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(500);
  });

  it('does not record any refund when a later Stripe history item belongs to another payment', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_batch_owner' },
    });
    const otherPayment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_batch_other' },
    });
    w.t.op('refunds.record', {
      orderId: order.id,
      data: {
        amount_minor: 1_000,
        payment_id: otherPayment.id,
        transaction_id: 'stripe:re_batch_other',
      },
    });

    expect(
      failure(() =>
        w.t.op('stripe.event', {
          type: 'refund_history',
          chargeId: 'ch_batch_owner',
          paymentIntentId: 'pi_batch_owner',
          currency: 'EUR',
          refunds: [
            {
              refundId: 're_batch_first',
              chargeId: 'ch_batch_owner',
              paymentIntentId: 'pi_batch_owner',
              currency: 'EUR',
              amountMinor: 1_000,
              status: 'succeeded',
              reason: null,
              requestKey: null,
            },
            {
              refundId: 're_batch_other',
              chargeId: 'ch_batch_owner',
              paymentIntentId: 'pi_batch_owner',
              currency: 'EUR',
              amountMinor: 1_000,
              status: 'succeeded',
              reason: null,
              requestKey: null,
            },
          ],
        }),
      ).code,
    ).toBe('conflict');
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(1_000);
    expect(
      w.t
        .op('refunds.list', { order_id: order.id, limit: 10 })
        .data.map((refund) => [refund.transaction_id, refund.amount_minor]),
    ).toEqual([['stripe:re_batch_other', 1_000]]);
  });

  it('releases unstarted parts after one Stripe payment refund fails', () => {
    const w = commerceWorld();
    connectStripe(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_old' },
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 5_000, method: 'card', transaction_id: 'pi_new' },
    });
    const requestKey = '00000000-0000-4000-8000-000000000033';
    const plan = w.t.op('stripe.refundPlan', {
      orderId: order.id,
      paymentId: null,
      amountMinor: 10_000,
      idempotencyKey: requestKey,
    });
    expect(plan.parts).toHaveLength(2);
    sync(
      w,
      're_failed_part',
      plan.parts[0]!.amountMinor,
      'failed',
      'Declined',
      requestKey,
      plan.parts[0]!.paymentIntentId,
    );
    expect(
      w.t.op('stripe.refundPartStart', {
        idempotencyKey: requestKey,
        paymentId: plan.parts[0]!.paymentId,
      }).action,
    ).toBe('failed');
    expect(
      w.t.op('stripe.refundPartStart', {
        idempotencyKey: requestKey,
        paymentId: plan.parts[1]!.paymentId,
      }).action,
    ).toBe('failed');
    expect(
      w.t.op('stripe.refundPlan', {
        orderId: order.id,
        paymentId: null,
        amountMinor: 10_000,
        idempotencyKey: '00000000-0000-4000-8000-000000000034',
      }).parts,
    ).toHaveLength(2);
  });

  it('retains a completed Stripe refund request across an older backup restore', () => {
    const { w, orderId, total } = paidOrder();
    const backup = createSqlBackup(nodeBackupSql(w.t.db.raw), {
      metaTable: 'tenant_meta',
      exclude: ['stripe_renewal_attempts', 'crm_stripe_refund_requests'],
    });
    const snapshot = backup.dump(null);
    const request = {
      orderId,
      paymentId: null,
      amountMinor: 2_000,
      expectedRefundableMinor: total,
      idempotencyKey: '00000000-0000-4000-8000-000000000035',
      reason: 'Damaged',
    };
    const plan = w.t.op('stripe.refundPlan', request);
    w.t.op('stripe.refundPartStart', {
      idempotencyKey: request.idempotencyKey,
      paymentId: plan.parts[0]!.paymentId,
    });
    expect(
      sync(w, 're_after_restore', 2_000, 'succeeded', 'Damaged', request.idempotencyKey).refund
        ?.amount_minor,
    ).toBe(2_000);

    backup.wipe();
    for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
    w.t.clock.now += 25 * 60 * 60_000;
    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', {
          ...request,
          amountMinor: total - 1_999,
          idempotencyKey: '00000000-0000-4000-8000-000000000036',
        }),
      ).code,
    ).toBe('validation_failed');
    expect(
      failure(() =>
        w.t.op('refunds.record', {
          orderId,
          data: { amount_minor: total - 1_999, expected_refundable_minor: total },
        }),
      ).code,
    ).toBe('validation_failed');
    const restoredPlan = w.t.op('stripe.refundPlan', request);
    expect(
      w.t.op('stripe.refundPartStart', {
        idempotencyKey: request.idempotencyKey,
        paymentId: restoredPlan.parts[0]!.paymentId,
      }),
    ).toMatchObject({ action: 'succeeded', part: { refundId: 're_after_restore' } });
    expect(
      sync(w, 're_after_restore', 2_000, 'succeeded', 'Damaged', request.idempotencyKey).refund
        ?.transaction_id,
    ).toBe('stripe:re_after_restore');
    expect(w.t.op('refunds.list', { order_id: orderId, limit: 10 }).data).toHaveLength(1);
  });

  it('rejects a manual refund confirmation when a payment changed the refundable balance', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 4_000, method: 'bank_transfer', transaction_id: 'bt_1' },
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 6_000, method: 'bank_transfer', transaction_id: 'bt_2' },
    });

    expect(
      failure(() =>
        w.t.op('refunds.record', {
          orderId: order.id,
          data: {
            amount_minor: 4_000,
            expected_refundable_minor: 4_000,
            idempotency_key: '00000000-0000-4000-8000-000000000024',
          },
        }),
      ).code,
    ).toBe('conflict');
  });

  it('records the refund once whether the CRM action or the webhook comes first', () => {
    const { w, orderId, total } = paidOrder();
    // CRM action first, then the webhook of the same refund.
    const first = sync(w, 're_1', 1_000).refund;
    expect(first).toMatchObject({ amount_minor: 1_000, reason: 'Damaged' });
    webhook(w, 're_1', 1_000);
    expect(sync(w, 're_1', 1_000).refund?.id).toBe(first?.id);
    // Webhook first for the second refund, then the CRM action.
    webhook(w, 're_2', total - 1_000);
    expect(sync(w, 're_2', total - 1_000).refund?.amount_minor).toBe(total - 1_000);
    const order = w.t.op('orders.get', { id: orderId });
    expect(order).toMatchObject({ status: 'refunded', refunded_minor: total });
    expect(w.t.op('refunds.list', { order_id: orderId, limit: 10 }).data).toHaveLength(2);
    expect(
      failure(() => w.t.op('stripe.refundPlan', { orderId, paymentId: null, amountMinor: null }))
        .code,
    ).toBe('conflict');
  });

  it('does not allocate a CRM-only refund to a Stripe payment', () => {
    const { w, orderId, total } = paidOrder();
    enableFicBilling(w, orderId);
    const paymentId = w.t.db.all<{ id: string }>(
      'SELECT id FROM crm_payments WHERE order_id = ? AND transaction_id = ?',
      orderId,
      'pi_1',
    )[0]?.id;
    expect(paymentId).toBeDefined();
    for (const payment_id of [undefined, paymentId]) {
      expect(
        failure(() =>
          w.t.op('refunds.record', {
            orderId,
            data: {
              amount_minor: 1_000,
              expected_refundable_minor: total,
              idempotency_key: '00000000-0000-4000-8000-000000000057',
              ...(payment_id === undefined ? {} : { payment_id }),
            },
          }),
        ).code,
      ).toBe('conflict');
    }
    expect(w.t.op('orders.get', { id: orderId }).refunded_minor).toBe(0);
    expect(w.t.op('refunds.list', { order_id: orderId, limit: 10 }).data).toHaveLength(0);
  });

  it('does not record pending Stripe refunds until Stripe reports success', () => {
    const { w, orderId } = paidOrder();
    expect(sync(w, 're_pending', 1_000, 'pending').refund).toBeNull();
    webhook(w, 're_pending', 1_000, 'pending');
    expect(w.t.op('refunds.list', { order_id: orderId, limit: 10 }).data).toHaveLength(0);
    expect(w.t.op('orders.get', { id: orderId }).refunded_minor).toBe(0);

    webhook(w, 're_pending', 1_000, 'succeeded');
    webhook(w, 're_pending', 1_000, 'succeeded');
    expect(w.t.op('refunds.list', { order_id: orderId, limit: 10 }).data).toHaveLength(1);
    expect(w.t.op('orders.get', { id: orderId }).refunded_minor).toBe(1_000);
  });

  it('keeps manual CRM refunds apart from the Stripe totals', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ name: 'Course', unit_price_minor: 10_000, tax_rate_bps: 0 }],
    });
    const orderId = order.id;
    w.t.op('payments.record', {
      orderId,
      data: { amount_minor: 6_000, method: 'card', transaction_id: 'pi_1' },
    });
    w.t.op('payments.record', {
      orderId,
      data: { amount_minor: 4_000, method: 'bank_transfer', transaction_id: 'bt_1' },
    });
    w.t.op('refunds.record', { orderId, data: { amount_minor: 500, reason: 'Cash back' } });
    expect(
      w.t.op('stripe.refundPlan', { orderId, paymentId: null, amountMinor: null }).parts[0]
        ?.amountMinor,
    ).toBe(6_000);
    expect(sync(w, 're_1', 2_000).refund?.amount_minor).toBe(2_000);
    expect(w.t.op('orders.get', { id: orderId }).refunded_minor).toBe(2_500);
  });

  it('refuses payments recorded by hand', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ product_id: w.mug }],
    });
    const payment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: order.total_minor, method: 'bank_transfer' },
    });
    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', { orderId: order.id, paymentId: null, amountMinor: null }),
      ).code,
    ).toBe('conflict');
    expect(
      failure(() =>
        w.t.op('stripe.refundPlan', {
          orderId: order.id,
          paymentId: payment.id,
          amountMinor: null,
        }),
      ).code,
    ).toBe('validation_failed');
  });
});

describe('subscriptions bought through a checkout', () => {
  it('charges the setup fee once and the repeating promo on the next renewals, off-session', () => {
    const w = commerceWorld();
    connectStripe(w);
    const product = w.t.op('products.create', {
      name: 'Coaching',
      price_minor: 10_000,
      currency: 'EUR',
      tax_rate_bps: 0,
      plans: [{ name: 'Monthly', interval: 'month', price_minor: 10_000, setup_fee_minor: 5_000 }],
    });
    const planId = product.plans[0]?.id ?? '';
    w.t.op('promoCodes.create', {
      code: 'HALF3',
      kind: 'percent',
      percent_bps: 5000,
      duration: 'repeating',
      duration_periods: 3,
    });
    const c = checkout(w, { items: [{ id: 'i1', kind: 'plan', ref_id: planId }] });
    const prepared = prepare(w, c.id, 'h1', { promo_code: 'HALF3' });
    expect(prepared.save).toBe(true);
    expect(prepared.quote.lines.map((l) => l.kind)).toEqual(['item', 'setup_fee']);
    expect(prepared.quote.recurring).toMatchObject({
      amount_minor: 10_000,
      discounted_periods: 2,
      discounted_amount_minor: 5_000,
    });
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);

    const sub = w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data[0];
    expect(sub).toMatchObject({ status: 'active', autopay: true, discount: { periods_left: 2 } });
    const renewalTotals: number[] = [];
    for (let period = 1; period <= 3; period += 1) {
      w.t.clock.now += 32 * DAY;
      w.t.op('billing.run', {});
      const due = w.t.op('commerce.chargesDue', {});
      expect(due).toHaveLength(1);
      const charge = due[0];
      if (charge === undefined) throw new Error('no charge due');
      expect(charge).toMatchObject({ customerId: 'cus_1', paymentMethodId: 'pm_1', attempt: 1 });
      // Leased: the next alarm does not pick it up again.
      expect(w.t.op('commerce.chargesDue', {})).toHaveLength(0);
      renewalTotals.push(charge.amountMinor);
      w.t.op('commerce.chargeResult', {
        orderId: charge.orderId,
        attempt: 1,
        intentId: `pi_r${String(period)}`,
        status: 'succeeded',
        amountReceived: charge.amountMinor,
        failureMessage: null,
      });
      expect(w.t.op('orders.get', { id: charge.orderId }).status).toBe('paid');
    }
    // Two discounted renewals, then the full price; no setup fee on renewals.
    expect(renewalTotals).toEqual([5_000, 5_000, 10_000]);
  });

  it('retries a declined renewal and settles it from the webhook', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'plan', ref_id: w.monthly }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);
    w.t.clock.now += 32 * DAY;
    w.t.op('billing.run', {});
    const [charge] = w.t.op('commerce.chargesDue', {});
    if (charge === undefined) throw new Error('no charge due');
    w.t.op('commerce.chargeResult', {
      orderId: charge.orderId,
      attempt: 1,
      intentId: 'pi_r1',
      status: 'failed',
      amountReceived: 0,
      failureMessage: 'insufficient_funds',
    });
    expect(
      w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data[0]?.status,
    ).toBe('past_due');
    expect(w.t.op('commerce.chargesDue', {})).toHaveLength(0);
    w.t.clock.now += 3 * DAY + 1;
    const [retry] = w.t.op('commerce.chargesDue', {});
    expect(retry).toMatchObject({ orderId: charge.orderId, attempt: 2 });
    const event = {
      type: 'intent' as const,
      intent: {
        intentId: 'pi_r2',
        kind: 'payment' as const,
        status: 'succeeded',
        amountReceived: charge.amountMinor,
        customerId: 'cus_1',
        paymentMethodId: 'pm_1',
        failureMessage: null,
      },
      metadata: { amable_kind: 'renewal', amable_order: charge.orderId, amable_attempt: '2' },
    };
    expect(w.t.op('stripe.event', event)).toEqual({ handled: true });
    w.t.op('stripe.event', event);
    const order = w.t.op('orders.get', { id: charge.orderId });
    expect(order).toMatchObject({ status: 'paid', paid_minor: charge.amountMinor });
    expect(
      w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data[0]?.status,
    ).toBe('active');
  });

  it('records a renewal captured by Stripe after the order was paid by bank transfer', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'plan', ref_id: w.monthly }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);
    w.t.clock.now += 32 * DAY;
    w.t.op('billing.run', {});
    const [charge] = w.t.op('commerce.chargesDue', {});
    if (charge === undefined) throw new Error('no charge due');
    w.t.op('commerce.chargeResult', {
      orderId: charge.orderId,
      attempt: 1,
      intentId: 'pi_late_renewal',
      status: 'processing',
      amountReceived: 0,
      failureMessage: null,
    });
    w.t.op('payments.record', {
      orderId: charge.orderId,
      data: { amount_minor: charge.amountMinor, method: 'bank_transfer' },
    });
    expect(w.t.op('orders.get', { id: charge.orderId })).toMatchObject({
      status: 'paid',
      paid_minor: charge.amountMinor,
    });

    const event = {
      type: 'intent' as const,
      intent: {
        intentId: 'pi_late_renewal',
        kind: 'payment' as const,
        status: 'succeeded',
        amountReceived: charge.amountMinor,
        customerId: 'cus_1',
        paymentMethodId: 'pm_1',
        failureMessage: null,
      },
      metadata: { amable_kind: 'renewal', amable_order: charge.orderId, amable_attempt: '1' },
    };
    expect(w.t.op('stripe.event', event)).toEqual({ handled: true });
    expect(w.t.op('stripe.event', event)).toEqual({ handled: true });

    expect(w.t.op('orders.get', { id: charge.orderId })).toMatchObject({
      status: 'paid',
      paid_minor: charge.amountMinor * 2,
    });
    expect(w.t.op('payments.list', { order_id: charge.orderId, limit: 10 }).data).toHaveLength(2);
  });
});

describe('automatic charges and the subscription lifecycle', () => {
  function renewalDue(bill = true, currency = 'EUR') {
    const w = commerceWorld();
    const plan =
      currency === 'EUR'
        ? w.monthly
        : w.t.op('products.create', {
            name: 'CRM Pro',
            price_minor: 4_900,
            currency,
            plans: [{ name: 'Monthly', interval: 'month', price_minor: 4_900 }],
          }).plans[0]!.id;
    connectStripe(w, 'acct_fixture');
    const c = checkout(w, { items: [{ id: 'i1', kind: 'plan', ref_id: plan }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);
    const sub = w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data[0];
    if (sub === undefined) throw new Error('no subscription');
    w.t.clock.now += 32 * DAY;
    if (bill) w.t.op('billing.run', {});
    return { w, sub, contactId: prepared.contactId };
  }

  async function fakeRenewals(w: CommerceWorld, fetch: StripeFetch, run: () => Promise<void>) {
    overrideAuthServices(async () => ({}) as AuthServices);
    overrideCommerceRuntime(() => ({
      now: () => w.t.clock.now,
      limiter: {} as never,
      secretBox: {
        encrypt: async (value: string) => `synthetic:${value}`,
        decrypt: async (value: string) => value.replace(/^synthetic:/, ''),
      } as never,
      fetch: async (url, init) => {
        const response = await fetch(url, init);
        const body: unknown = await response
          .clone()
          .json()
          .catch(() => null);
        if (
          typeof body === 'object' &&
          body !== null &&
          'status' in body &&
          body.status === 'succeeded' &&
          (!('latest_charge' in body) || body.latest_charge == null)
        ) {
          const paymentIntent = body as {
            amount?: number;
            amount_received?: number;
            currency?: string;
          };
          return Response.json({
            ...body,
            latest_charge: {
              id: 'ch_test',
              amount: paymentIntent.amount_received ?? paymentIntent.amount ?? 0,
              amount_refunded: 0,
              created: Math.floor(w.t.clock.now / 1000),
              currency: paymentIntent.currency ?? 'eur',
              payment_method_details: { type: 'card' },
            },
          });
        }
        return response;
      },
    }));
    try {
      await run();
    } finally {
      overrideCommerceRuntime(null);
      overrideAuthServices(null);
    }
  }

  it('renews in krónur: Stripe counts hundredths, the order whole units', async () => {
    const { w } = renewalDue(true, 'ISK');
    const asked: Array<string | null> = [];
    await fakeRenewals(
      w,
      async (_url, init) => {
        const amount = new URLSearchParams(String(init?.body)).get('amount');
        asked.push(amount);
        return Response.json({
          id: 'pi_isk',
          status: 'succeeded',
          amount_received: Number(amount),
          currency: 'isk',
        });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
      },
    );
    expect(asked).toEqual(['490000']);
    expect(w.t.op('payments.list', { limit: 10 }).data.map((p) => p.amount_minor)).toEqual([
      4_900, 4_900,
    ]);
  });

  it('does not charge the saved card after a pause or an immediate cancellation', () => {
    const paused = renewalDue();
    paused.w.t.op('subscriptions.pause', { id: paused.sub.id });
    expect(paused.w.t.op('commerce.chargesDue', {})).toHaveLength(0);

    const cancelled = renewalDue();
    cancelled.w.t.op('subscriptions.cancel', {
      id: cancelled.sub.id,
      data: { at_period_end: false },
    });
    expect(cancelled.w.t.op('commerce.chargesDue', {})).toHaveLength(0);
  });

  it('settles the final used period after a subscription ends naturally', async () => {
    const { w, sub } = renewalDue();
    w.t.op('subscriptions.cancel', { id: sub.id, data: { at_period_end: true } });
    w.t.clock.now += 35 * DAY;
    w.t.op('billing.run', {});
    expect(w.t.op('subscriptions.get', { id: sub.id }).status).toBe('cancelled');
    await fakeRenewals(
      w,
      async () =>
        Response.json({ id: 'pi_final_period', status: 'succeeded', amount_received: 10_000 }),
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
      },
    );
  });

  it('keeps the attempt when nothing was charged (Stripe disconnected)', () => {
    const { w } = renewalDue();
    const [charge] = w.t.op('commerce.chargesDue', {});
    if (charge === undefined) throw new Error('no charge due');
    w.t.op('commerce.chargeResult', {
      orderId: charge.orderId,
      attempt: charge.attempt,
      intentId: null,
      status: 'skipped',
      amountReceived: 0,
      failureMessage: null,
    });
    w.t.clock.now += DAY + 1;
    expect(w.t.op('commerce.chargesDue', {})).toEqual([
      expect.objectContaining({ orderId: charge.orderId, attempt: 1 }),
    ]);
  });

  it('passes the buyer email for the Stripe receipt', () => {
    const { w } = renewalDue();
    expect(w.t.op('commerce.chargesDue', {})[0]?.receiptEmail).toBe(BUYER.email);
  });

  it('waits during a hold and reuses the same Stripe request after an ambiguous response', async () => {
    const { w, contactId } = renewalDue();
    const requests: Array<{ key: string | null; body: string }> = [];
    await fakeRenewals(
      w,
      async (_url, init) => {
        requests.push({
          key: new Headers(init?.headers).get('idempotency-key'),
          body: String(init?.body),
        });
        if (requests.length === 1) throw new Error('synthetic response interrupted');
        return Response.json({ id: 'pi_renewal', status: 'succeeded', amount_received: 10_000 });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(new URLSearchParams(requests[0]?.body).get('receipt_email')).toBe(BUYER.email);
        w.t.op(
          'contacts.update',
          { id: contactId, data: { emails: [{ email: 'changed@example.test' }] } },
          {
            type: 'api_key',
            id: 'fixture',
            canReadSensitive: false,
            suppressOutbound: true,
          },
        );
        w.t.clock.now += 16 * 60_000;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toHaveLength(1);
        const { generation } = w.t.op('workspace.outboundHold.status', {});
        w.t.op('workspace.outboundHold.approve', { generation });
        w.t.clock.now += 16 * 60_000;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual(requests[0]);
      },
    );
  });

  it('requires reconciliation immediately on a Stripe idempotency mismatch', async () => {
    const { w } = renewalDue();
    let requests = 0;
    await fakeRenewals(
      w,
      async () => {
        requests++;
        return Response.json(
          { error: { type: 'idempotency_error', message: 'Different parameters' } },
          { status: 400 },
        );
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        w.t.clock.now += 16 * 60_000;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toBe(1);
      },
    );
  });

  it('stops replay after the Stripe key expires and allows a verified event to settle the order', async () => {
    const { w, contactId } = renewalDue();
    const requests: Array<{ order: string | null; attempt: string | null; key: string | null }> =
      [];
    await fakeRenewals(
      w,
      async (_url, init) => {
        const body = new URLSearchParams(String(init?.body));
        requests.push({
          order: body.get('metadata[amable_order]'),
          attempt: body.get('metadata[amable_attempt]'),
          key: new Headers(init?.headers).get('idempotency-key'),
        });
        return Response.json(
          { error: { type: 'api_error', message: 'Indeterminate result' } },
          { status: 500 },
        );
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        w.t.clock.now += 16 * 60_000;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual(requests[0]);
        const request = requests[0]!;
        expect(request.attempt).toBe('1');
        expect(w.t.op('orders.get', { id: request.order! }).status).toBe('unpaid');
        const subscription = w.t.op('subscriptions.list', { limit: 10, contact_id: contactId })
          .data[0];
        expect(subscription?.status).toBe('active');
        w.t.clock.now += DAY + 1;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toHaveLength(2);
        expect(
          w.t.op('stripe.event', {
            type: 'intent',
            intent: {
              intentId: 'pi_renewal',
              kind: 'payment',
              status: 'succeeded',
              amountReceived: 10_000,
              customerId: 'cus_1',
              paymentMethodId: 'pm_1',
              failureMessage: null,
            },
            metadata: { amable_kind: 'renewal', amable_order: request.order!, amable_attempt: '1' },
          }),
        ).toEqual({ handled: true });
        expect(w.t.op('orders.get', { id: request.order! }).status).toBe('paid');
      },
    );
  });

  it.each([0, 1])(
    'holds a renewal left open by the previous runner after %i counted attempts',
    async (attempts) => {
      const { w, sub } = renewalDue();
      const orderId = w.t.db.all<{ id: string }>(
        'SELECT id FROM crm_orders WHERE next_charge_at IS NOT NULL',
      )[0]!.id;
      // The previous runner counted a processing charge as done and scheduled the next attempt a day later.
      w.t.db.run(
        'UPDATE crm_orders SET auto_charge_attempts = ?, next_charge_at = ? WHERE id = ?',
        attempts,
        w.t.clock.now + DAY,
        orderId,
      );
      const hold = tenantMigrations.find((migration) => migration.name === 'hold_legacy_renewals')!;
      for (const statement of hold.statements) w.t.db.run(statement);
      const charged: Array<string | null> = [];
      await fakeRenewals(
        w,
        async (_url, init) => {
          charged.push(new URLSearchParams(String(init?.body)).get('metadata[amable_order]'));
          return Response.json({
            id: 'pi_next_period',
            status: 'succeeded',
            amount_received: 10_000,
          });
        },
        async () => {
          w.t.clock.now += DAY + 1;
          expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
          expect(charged).toEqual([]);
          // Stripe confirms the charge of the previous runner.
          w.t.op('stripe.event', {
            type: 'intent',
            intent: {
              intentId: 'pi_legacy',
              kind: 'payment',
              status: 'succeeded',
              amountReceived: 10_000,
              customerId: 'cus_1',
              paymentMethodId: 'pm_1',
              failureMessage: null,
            },
            metadata: { amable_kind: 'renewal', amable_order: orderId, amable_attempt: '1' },
          });
          expect(w.t.op('orders.get', { id: orderId }).status).toBe('paid');
          w.t.clock.now += 32 * DAY;
          w.t.op('billing.run', {});
          expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
          expect(charged).toHaveLength(1);
          expect(w.t.op('orders.get', { id: charged[0]! }).subscription_id).toBe(sub.id);
          expect(charged[0]).not.toBe(orderId);
        },
      );
    },
  );

  it('never charges again after a late failure while a counted legacy charge can still succeed', async () => {
    const { w } = renewalDue();
    const orderId = w.t.db.all<{ id: string }>(
      'SELECT id FROM crm_orders WHERE next_charge_at IS NOT NULL',
    )[0]!.id;
    w.t.db.run('UPDATE crm_orders SET auto_charge_attempts = 1 WHERE id = ?', orderId);
    const hold = tenantMigrations.find((migration) => migration.name === 'hold_legacy_renewals')!;
    for (const statement of hold.statements) w.t.db.run(statement);
    expect(
      w.t.db.all('SELECT attempt, request_hash FROM stripe_renewal_attempts ORDER BY attempt'),
    ).toEqual([
      { attempt: 2, request_hash: 'legacy-unverified' },
      { attempt: 3, request_hash: 'legacy-unverified' },
    ]);
    let requests = 0;
    await fakeRenewals(
      w,
      async () => {
        requests += 1;
        return Response.json({ id: 'pi_third', status: 'succeeded', amount_received: 10_000 });
      },
      async () => {
        w.t.op('stripe.event', {
          type: 'intent',
          intent: {
            intentId: 'pi_second',
            kind: 'payment',
            status: 'requires_payment_method',
            amountReceived: 0,
            customerId: 'cus_1',
            paymentMethodId: 'pm_1',
            failureMessage: 'declined',
          },
          metadata: { amable_kind: 'renewal', amable_order: orderId, amable_attempt: '2' },
        });
        w.t.clock.now += 6 * DAY;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toBe(0);
      },
    );
  });

  it('holds a renewal counted by a release without the ledger after a rollback', async () => {
    const { w } = renewalDue();
    w.t.db.run('UPDATE crm_orders SET auto_charge_attempts = 1 WHERE next_charge_at IS NOT NULL');
    let requests = 0;
    await fakeRenewals(
      w,
      async () => {
        requests += 1;
        return Response.json({ id: 'pi_second', status: 'succeeded', amount_received: 10_000 });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toBe(0);
        expect(w.t.op('commerce.chargesDue', {})).toEqual([]);
      },
    );
  });

  it('holds a processing renewal counted by a release without the ledger after a rollback', async () => {
    const { w } = renewalDue();
    let requests = 0;
    await fakeRenewals(
      w,
      async () => {
        requests += 1;
        return Response.json({ id: 'pi_first', status: 'processing', amount_received: 0 });
      },
      async () => {
        await runRenewalCharges({} as Env, w.t.op);
        expect(requests).toBe(1);
        w.t.db.run(
          'UPDATE crm_orders SET auto_charge_attempts = 1 WHERE next_charge_at IS NOT NULL',
        );
        w.t.clock.now += DAY + 1;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(requests).toBe(1);
      },
    );
  });

  it('retries a renewal on schedule after a declined charge', async () => {
    const { w } = renewalDue();
    const attempts: Array<string | null> = [];
    await fakeRenewals(
      w,
      async (_url, init) => {
        attempts.push(new URLSearchParams(String(init?.body)).get('metadata[amable_attempt]'));
        return attempts.length === 1
          ? Response.json(
              {
                error: {
                  type: 'card_error',
                  message: 'declined',
                  decline_code: 'generic_decline',
                  payment_intent: {
                    id: 'pi_first',
                    status: 'requires_payment_method',
                    amount_received: 0,
                  },
                },
              },
              { status: 402 },
            )
          : Response.json({ id: 'pi_retry', status: 'succeeded', amount_received: 10_000 });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 1 });
        w.t.clock.now += 3 * DAY + 1;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        expect(attempts).toEqual(['1', '2']);
      },
    );
  });

  it('looks up the same processing intent instead of creating a second charge', async () => {
    const { w } = renewalDue();
    const requests: Array<{ method: string | undefined; url: string }> = [];
    await fakeRenewals(
      w,
      async (url, init) => {
        requests.push({ method: init?.method, url });
        return Response.json({
          id: 'pi_pending',
          status: init?.method === 'POST' ? 'processing' : 'succeeded',
          amount_received: init?.method === 'POST' ? 0 : 10_000,
        });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        w.t.op('stripe.saveAccount', {
          tenantId: 'tenant_test',
          publishableKey: 'pk_test_rotated',
          accountId: 'acct_fixture',
          secret: null,
          webhook: null,
        });
        w.t.clock.now += DAY + 1;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        expect(requests).toEqual([
          { method: 'POST', url: 'https://api.stripe.com/v1/payment_intents' },
          { method: 'GET', url: 'https://api.stripe.com/v1/payment_intents/pi_pending' },
        ]);
      },
    );
  });

  it('does not retry an uncertain payment using a new unverified Stripe credential', async () => {
    const { w } = renewalDue();
    let payments = 0;
    await fakeRenewals(
      w,
      async () => {
        payments += 1;
        throw new Error('synthetic response interrupted');
      },
      async () => {
        await runRenewalCharges({} as Env, w.t.op);
        w.t.op('stripe.saveAccount', {
          tenantId: 'tenant_test',
          publishableKey: 'pk_test_0123456789abcdef',
          secret: { enc: 'enc:fixture-rotated', hint: 'test' },
          webhook: null,
        });
        w.t.clock.now += 16 * 60_000;
        await runRenewalCharges({} as Env, w.t.op);
        expect(payments).toBe(1);
        expect(w.t.db.all('SELECT reconcile_at FROM stripe_renewal_attempts')).toEqual([
          { reconcile_at: expect.any(Number) },
        ]);
      },
    );
  });

  it('records an Intent requiring customer action for reconciliation without starting another charge', async () => {
    const { w } = renewalDue();
    let payments = 0;
    await fakeRenewals(
      w,
      async () => {
        payments += 1;
        return Response.json({
          id: 'pi_requires_action',
          status: 'requires_action',
          amount_received: 0,
        });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(
          w.t.db.all('SELECT stripe_intent_id, reconcile_at FROM stripe_renewal_attempts'),
        ).toEqual([{ stripe_intent_id: 'pi_requires_action', reconcile_at: expect.any(Number) }]);
        w.t.clock.now += 2 * DAY;
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(payments).toBe(1);
      },
    );
  });

  it('retrieves a previously settled charge after restoring an older order snapshot', async () => {
    const { w } = renewalDue();
    const backup = createSqlBackup(nodeBackupSql(w.t.db.raw), {
      metaTable: 'tenant_meta',
      exclude: ['stripe_renewal_attempts'],
    });
    const snapshot = backup.dump(null);
    expect(snapshot.next).toBeNull();
    const requests: string[] = [];
    await fakeRenewals(
      w,
      async (_url, init) => {
        requests.push(init?.method ?? '');
        return Response.json({ id: 'pi_original', status: 'succeeded', amount_received: 10_000 });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        backup.wipe();
        for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        expect(requests).toEqual(['POST', 'GET']);
      },
    );
  });

  it('does not charge a billing period again after a restore regenerates its order', async () => {
    const { w } = renewalDue(false);
    const backup = createSqlBackup(nodeBackupSql(w.t.db.raw), {
      metaTable: 'tenant_meta',
      exclude: ['stripe_renewal_attempts'],
    });
    const snapshot = backup.dump(null);
    expect(snapshot.next).toBeNull();
    const renewal = () =>
      w.t.db.all<{ id: string }>('SELECT id FROM crm_orders WHERE next_charge_at IS NOT NULL')[0]
        ?.id;
    let payments = 0;
    await fakeRenewals(
      w,
      async () => {
        payments += 1;
        return Response.json({
          id: `pi_fixture_${payments}`,
          status: 'succeeded',
          amount_received: 10_000,
        });
      },
      async () => {
        w.t.op('billing.run', {});
        const original = renewal();
        expect(original).toBeDefined();
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        backup.wipe();
        for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
        w.t.op('billing.run', {});
        expect(renewal()).toBeDefined();
        expect(renewal()).not.toBe(original);
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(payments).toBe(1);
      },
    );
  });

  it('keeps authorized renewals pending until the workspace restore finishes', async () => {
    const { w } = renewalDue();
    const restore = beginOutboundHoldRestore(w.t.ctx());
    let payments = 0;
    await fakeRenewals(
      w,
      async (_url, init) => {
        payments += 1;
        expect(new URLSearchParams(String(init?.body)).has('receipt_email')).toBe(false);
        return Response.json({
          id: 'pi_after_restore',
          status: 'succeeded',
          amount_received: 10_000,
        });
      },
      async () => {
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 0, failed: 0 });
        expect(payments).toBe(0);
        expect(finishOutboundHoldRestore(w.t.ctx(), restore!)).toBe(true);
        expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
        expect(payments).toBe(1);
      },
    );
  });

  it('still settles an authorized renewal without sending a CRM receipt address during a hold', async () => {
    const { w } = renewalDue();
    w.t.op(
      'contacts.create',
      { given_name: 'Restricted fixture' },
      {
        type: 'api_key',
        id: 'fixture',
        canReadSensitive: false,
        suppressOutbound: true,
      },
    );
    const requests: URLSearchParams[] = [];
    overrideAuthServices(async () => ({}) as AuthServices);
    overrideCommerceRuntime(() => ({
      now: () => w.t.clock.now,
      limiter: {} as never,
      secretBox: { decrypt: async () => 'sk_test_local_fixture' } as never,
      fetch: async (_url, init) => {
        requests.push(new URLSearchParams(String(init?.body)));
        return Response.json({
          id: 'pi_renewal',
          status: 'succeeded',
          amount_received: 10_000,
          latest_charge: {
            id: 'ch_renewal',
            amount: 10_000,
            amount_refunded: 0,
            created: Math.floor(w.t.clock.now / 1000),
            payment_method_details: { type: 'card' },
          },
        });
      },
    }));
    try {
      expect(await runRenewalCharges({} as Env, w.t.op)).toEqual({ charged: 1, failed: 0 });
    } finally {
      overrideCommerceRuntime(null);
      overrideAuthServices(null);
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]?.get('receipt_email')).toBeNull();
    expect(requests[0]?.get('customer')).toBe('cus_1');
    expect(requests[0]?.get('payment_method')).toBe('pm_1');
  });
});

describe('buyer tags and abandoned sessions', () => {
  it('tags the buyer only once the payment succeeds', () => {
    const w = commerceWorld();
    connectStripe(w);
    const tag = w.t.op('tags.create', { name: 'Customer' });
    const c = checkout(w, {
      items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
      crm: { tag_ids: [tag.id] },
    });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    expect(w.t.op('contacts.get', { id: prepared.contactId }).tag_ids).toEqual([]);
    succeed(w, 'pi_1', prepared.amountMinor);
    expect(w.t.op('contacts.get', { id: prepared.contactId }).tag_ids).toEqual([tag.id]);
  });

  it('expires unpaid sessions, drops their drafts, and still takes a late payment', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    const orderId = prepared.orderId ?? '';
    expect(w.t.op('checkout.expireSessions', {})).toEqual({ expired: 0, deleted: 0 });
    w.t.clock.now += 2 * DAY;
    expect(w.t.op('checkout.expireSessions', {})).toEqual({ expired: 1, deleted: 0 });
    expect(failure(() => w.t.op('orders.get', { id: orderId })).code).toBe('not_found');

    succeed(w, 'pi_1', prepared.amountMinor);
    expect(w.t.op('orders.get', { id: orderId })).toMatchObject({
      status: 'paid',
      paid_minor: prepared.amountMinor,
    });
  });

  it('deletes expired sessions after the retention', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'product', ref_id: w.course }] });
    prepare(w, c.id, 'h1');
    w.t.clock.now += 2 * DAY;
    w.t.op('checkout.expireSessions', {});
    w.t.clock.now += 31 * DAY;
    expect(w.t.op('checkout.expireSessions', {})).toEqual({ expired: 0, deleted: 1 });
  });
});

describe('switching Stripe account or mode', () => {
  it('disconnects the saved customers and cards of the previous mode', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, { items: [{ id: 'i1', kind: 'plan', ref_id: w.monthly }] });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);
    expect(w.t.op('stripe.settings', {}).saved_payment_methods).toBe(1);

    const same = w.t.op('stripe.saveAccount', {
      tenantId: 'tenant_test',
      publishableKey: 'pk_test_0123456789abcdef',
      accountId: 'acct_1',
      secret: { enc: 'enc:secret', hint: 'cdef' },
      webhook: null,
    });
    expect(same).toMatchObject({ account_changed: false, saved_payment_methods: 1 });
    expect(
      failure(() =>
        w.t.op('stripe.saveAccount', {
          tenantId: 'tenant_test',
          publishableKey: 'pk_live_0123456789abcdef',
          secret: null,
          webhook: null,
        }),
      ).code,
    ).toBe('validation_failed');

    const live = w.t.op('stripe.saveAccount', {
      tenantId: 'tenant_test',
      publishableKey: 'pk_live_0123456789abcdef',
      accountId: 'acct_1',
      secret: { enc: 'enc:live', hint: 'live' },
      webhook: null,
    });
    expect(live).toMatchObject({ account_changed: true, mode: 'live', saved_payment_methods: 0 });
    const sub = w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data[0];
    expect(sub?.autopay).toBe(false);

    const other = w.t.op('stripe.saveAccount', {
      tenantId: 'tenant_test',
      publishableKey: 'pk_live_0123456789abcdef',
      accountId: 'acct_2',
      secret: { enc: 'enc:other', hint: 'othr' },
      webhook: null,
    });
    expect(other.account_changed).toBe(true);
  });
});

describe('post-purchase offers', () => {
  function offerWorld() {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, {
      items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
      offers: [
        { key: 'up', kind: 'upsell', ref_id: w.mug, title: 'Mug', on_decline: 'down' },
        { key: 'down', kind: 'downsell', ref_id: w.mug, price_minor: 500, title: 'Cheaper mug' },
      ],
      settings: { first_offer: 'up' },
    });
    const prepared = prepare(w, c.id, 'h1');
    expect(prepared.save).toBe(true);
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);
    return { w, c, prepared };
  }

  it('shows the first offer after the payment and charges it once', () => {
    const { w, prepared } = offerWorld();
    expect(w.t.op('checkout.completion', { tokenHash: 'h1' }).next).toEqual({
      kind: 'offer',
      url: null,
    });
    expect(w.t.op('checkout.offerState', { tokenHash: 'h1' })).toMatchObject({
      status: 'offer',
      offer: { key: 'up', currency: 'EUR' },
    });

    const first = w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'up' });
    expect(first).toMatchObject({
      action: 'charge',
      customerId: 'cus_1',
      paymentMethodId: 'pm_1',
      attempt: 1,
    });
    // A double click before Stripe answers reuses the same draft order.
    const again = w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'up' });
    expect(again).toMatchObject({ action: 'charge', orderId: first.orderId });

    // 3-D Secure: further clicks only check the pending intent.
    w.t.op('checkout.offerSettle', {
      sessionId: first.sessionId,
      offerKey: 'up',
      orderId: first.orderId,
      intentId: 'pi_up',
      status: 'requires_action',
      amountReceived: 0,
      message: null,
    });
    expect(w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'up' })).toMatchObject({
      action: 'check',
      pendingIntentId: 'pi_up',
    });

    const settle = {
      sessionId: first.sessionId,
      offerKey: 'up',
      orderId: first.orderId,
      intentId: 'pi_up',
      status: 'succeeded' as const,
      amountReceived: first.amountMinor,
      message: null,
    };
    expect(w.t.op('checkout.offerSettle', settle)).toEqual({ state: 'accepted' });
    // The webhook arriving later does not record the payment twice.
    expect(w.t.op('checkout.offerSettle', settle)).toEqual({ state: 'stale' });
    const upsell = w.t.op('orders.get', { id: first.orderId ?? '' });
    expect(upsell).toMatchObject({
      status: 'paid',
      paid_minor: first.amountMinor,
      parent_order_id: prepared.orderId,
      source: 'checkout',
    });
    expect(w.t.op('checkout.offerState', { tokenHash: 'h1' })).toMatchObject({
      status: 'done',
      next: { kind: 'thank_you' },
    });
    expect(w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'up' }).action).toBe(
      'none',
    );
  });

  it('routes a decline to the downsell and ends the chain', () => {
    const { w } = offerWorld();
    expect(w.t.op('checkout.offerDecline', { tokenHash: 'h1', offerKey: 'up' })).toEqual({
      declined: true,
    });
    expect(w.t.op('checkout.offerDecline', { tokenHash: 'h1', offerKey: 'up' })).toEqual({
      declined: false,
    });
    expect(w.t.op('checkout.offerState', { tokenHash: 'h1' })).toMatchObject({
      status: 'offer',
      offer: { key: 'down', kind: 'downsell' },
    });
    const down = w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'down' });
    expect(down.action).toBe('charge');
    w.t.op('checkout.offerSettle', {
      sessionId: down.sessionId,
      offerKey: 'down',
      orderId: down.orderId,
      intentId: 'pi_down',
      status: 'failed',
      amountReceived: 0,
      message: 'card declined',
    });
    // The failed draft is removed; declining now ends the chain.
    expect(failure(() => w.t.op('orders.get', { id: down.orderId ?? '' })).code).toBe('not_found');
    expect(w.t.op('checkout.offerDecline', { tokenHash: 'h1', offerKey: 'down' })).toEqual({
      declined: true,
    });
    expect(w.t.op('checkout.offerState', { tokenHash: 'h1' })).toMatchObject({ status: 'done' });
  });

  it('starts the subscription of a plan offer paid after the window closed', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, {
      items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
      offers: [
        { key: 'plan', kind: 'upsell', item_kind: 'plan', ref_id: w.monthly, title: 'Membership' },
      ],
      settings: { first_offer: 'plan' },
    });
    const prepared = prepare(w, c.id, 'h1');
    attach(w, prepared, 'pi_1');
    succeed(w, 'pi_1', prepared.amountMinor);
    const charge = w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'plan' });
    const settle = {
      sessionId: charge.sessionId,
      offerKey: 'plan',
      orderId: charge.orderId,
      intentId: 'pi_plan',
      status: 'requires_action' as const,
      amountReceived: 0,
      message: null,
    };
    w.t.op('checkout.offerSettle', settle);
    // The buyer leaves; the window closes; 3-D Secure completes later.
    w.t.clock.now += 61 * 60_000;
    w.t.op('checkout.offerState', { tokenHash: 'h1' });
    const late = { ...settle, status: 'succeeded' as const, amountReceived: charge.amountMinor };
    expect(w.t.op('checkout.offerSettle', late)).toEqual({ state: 'stale' });
    expect(w.t.op('checkout.offerSettle', late)).toEqual({ state: 'stale' });
    const subs = w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data;
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ status: 'active', autopay: true });
    expect(w.t.op('orders.get', { id: charge.orderId ?? '' }).status).toBe('paid');
  });

  it('takes a payment that completes after the offer was declined', () => {
    const { w } = offerWorld();
    const up = w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'up' });
    w.t.op('checkout.offerDecline', { tokenHash: 'h1', offerKey: 'up' });
    expect(failure(() => w.t.op('orders.get', { id: up.orderId ?? '' })).code).toBe('not_found');
    w.t.op('checkout.offerSettle', {
      sessionId: up.sessionId,
      offerKey: 'up',
      orderId: up.orderId,
      intentId: 'pi_up',
      status: 'succeeded',
      amountReceived: up.amountMinor,
      message: null,
    });
    expect(w.t.op('orders.get', { id: up.orderId ?? '' })).toMatchObject({
      status: 'paid',
      paid_minor: up.amountMinor,
    });
  });

  it('expires the one-click window', () => {
    const { w } = offerWorld();
    w.t.clock.now += 61 * 60_000;
    expect(w.t.op('checkout.offerState', { tokenHash: 'h1' })).toMatchObject({ status: 'done' });
    expect(w.t.op('checkout.offerPrepare', { tokenHash: 'h1', offerKey: 'up' }).action).toBe(
      'none',
    );
  });

  it('records a zero-value trial offer without issuing a second invoice', () => {
    const w = commerceWorld();
    connectStripe(w);
    const c = checkout(w, {
      items: [{ id: 'course', kind: 'product', ref_id: w.course }],
      offers: [
        {
          key: 'trial',
          kind: 'upsell',
          item_kind: 'plan',
          ref_id: w.trialPlan,
          title: 'Free trial',
        },
      ],
      settings: { first_offer: 'trial' },
    });
    const prepared = prepare(w, c.id, 'trial-offer');
    attach(w, prepared, 'pi_trial_offer');
    succeed(w, 'pi_trial_offer', prepared.amountMinor);

    const offer = w.t.op('checkout.offerPrepare', {
      tokenHash: 'trial-offer',
      offerKey: 'trial',
    });
    expect(offer).toMatchObject({ action: 'free', amountMinor: 0 });
    expect(offer.orderId).not.toBeNull();
    w.t.op('checkout.offerSettle', {
      sessionId: offer.sessionId,
      offerKey: 'trial',
      orderId: offer.orderId,
      intentId: null,
      status: 'succeeded',
      amountReceived: 0,
      message: null,
    });

    expect(w.t.op('orders.get', { id: offer.orderId ?? '' })).toMatchObject({
      status: 'paid',
      total_minor: 0,
    });
    expect(
      w.t
        .op('invoices.list', { limit: 10 })
        .data.some((invoice) => invoice.order_id === offer.orderId),
    ).toBe(false);
    expect(
      w.t.op('subscriptions.list', { limit: 10, contact_id: prepared.contactId }).data,
    ).toHaveLength(1);
  });
});
