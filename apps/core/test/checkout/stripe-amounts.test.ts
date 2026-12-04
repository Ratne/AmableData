import { fromStripeAmount, toStripeAmount } from '@amable/api-types/currencies';
import { describe, expect, it } from 'vitest';
import { StripeClient } from '../../src/commerce/stripe/client';

async function sent(currency: string): Promise<Array<string | null>> {
  const bodies: URLSearchParams[] = [];
  const client = new StripeClient('sk_test_0123456789abcdef', async (_url, init) => {
    bodies.push(new URLSearchParams(String(init?.body)));
    return Response.json({ id: 'x' });
  });
  const common = { amount: 500, currency, receiptEmail: null, description: 'd', metadata: {} };
  await client.createPaymentIntent({ ...common, customer: 'cus_1', save: false, methodTypes: null }, 'k1');
  await client.updatePaymentIntent('pi_1', { ...common, save: false });
  await client.chargeSavedMethod({ ...common, customer: 'cus_1', paymentMethod: 'pm_1', offSession: true }, 'k2');
  await client.createRefund({ paymentIntent: 'pi_1', amount: 500, currency, metadata: {} }, 'k3');
  await client.createManagedCheckoutSession(
    {
      lines: [{ name: 'Course', amount: 500, taxCode: '' }],
      currency,
      email: null,
      successUrl: 'https://shop.example.com/ok',
      cancelUrl: 'https://shop.example.com/no',
      expiresAt: 0,
      metadata: {},
    },
    'k4',
  );
  return bodies.map((b) => b.get('amount') ?? b.get('line_items[0][price_data][unit_amount]'));
}

describe('amounts sent to Stripe', () => {
  // https://docs.stripe.com/currencies: 5 ISK is an amount of 500; JPY, CLP and MGA have no decimals.
  it.each([
    ['ISK', '50000'],
    ['UGX', '50000'],
    ['MGA', '500'],
    ['JPY', '500'],
    ['EUR', '500'],
    ['COP', '500'],
  ])('500 minor units of %s leave as %s in every call', async (currency, amount) => {
    expect(await sent(currency)).toEqual(Array.from({ length: 5 }, () => amount));
  });

  it('come back in minor units, whatever the case of the code', () => {
    for (const code of ['ISK', 'isk', 'UGX', 'MGA', 'EUR']) expect(fromStripeAmount(toStripeAmount(500, code), code)).toBe(500);
    expect(toStripeAmount(500, 'isk')).toBe(50_000);
    // Not a multiple of 100: never a fraction of a króna in the database.
    expect(fromStripeAmount(50_050, 'ISK')).toBe(501);
  });
});
