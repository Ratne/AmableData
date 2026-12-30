import { fromStripeAmount } from '@amable/api-types/currencies';
import {
  stripeChargeSettlementFacts,
  type StripeCheckoutSession,
  type StripePaymentIntent,
  type StripeSetupIntent,
} from '../commerce/stripe/client';
import type { OpenStripe } from '../commerce/stripe/runtime';
import { GatewayError } from '../public/context';
import type { IntentFacts } from './sessions';

/** Outcome of a payment as the TenantDb records it, read from the Stripe objects. */

export async function paymentFacts(
  intent: StripePaymentIntent,
  stripe: OpenStripe['client'],
): Promise<IntentFacts> {
  const facts: IntentFacts = {
    intentId: intent.id,
    kind: 'payment',
    status: intent.status,
    amountReceived: fromStripeAmount(intent.amount_received, intent.currency),
    customerId: intent.customer,
    paymentMethodId: intent.payment_method,
    failureMessage: intent.last_payment_error?.message ?? null,
  };
  if (intent.status !== 'succeeded') return facts;
  const charge =
    typeof intent.latest_charge === 'string'
      ? await stripe.retrieveCharge(intent.latest_charge)
      : intent.latest_charge;
  const settlement = charge === null ? null : stripeChargeSettlementFacts(charge);
  if (settlement === null) {
    throw new GatewayError(
      502,
      'payment_details_unavailable',
      'the successful Stripe charge details are not available yet',
    );
  }
  facts.paymentMethod = settlement.method;
  facts.paidAt = settlement.paidAt;
  return facts;
}

export function setupFacts(intent: StripeSetupIntent): IntentFacts {
  return {
    intentId: intent.id,
    kind: 'setup',
    status: intent.status,
    amountReceived: 0,
    customerId: intent.customer,
    paymentMethodId: intent.payment_method,
    failureMessage: intent.last_setup_error?.message ?? null,
  };
}

/**
 * A hosted page read from Stripe. After a failed bank debit it stays `complete`
 * and `unpaid`, like one still being collected: only its payment tells them apart.
 */
export async function hostedFacts(
  hosted: StripeCheckoutSession,
  stripe: OpenStripe['client'],
): Promise<IntentFacts> {
  if (
    hosted.status !== 'complete' ||
    hosted.payment_status !== 'unpaid' ||
    hosted.payment_intent === null
  )
    return checkoutFacts(hosted);
  // Not readable: taken as still being collected, and looked at again later.
  const intent = await stripe.retrievePaymentIntent(hosted.payment_intent).catch(() => null);
  return checkoutFacts(
    hosted,
    intent?.status === 'requires_payment_method' || intent?.status === 'canceled',
  );
}

/** A Stripe Checkout Session as intent facts (`failed`: its async payment failed). */
export function checkoutFacts(session: StripeCheckoutSession, failed = false): IntentFacts {
  const paid =
    session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
  return {
    intentId: session.id,
    kind: 'checkout',
    status: paid
      ? 'succeeded'
      : failed || session.status === 'expired'
        ? 'canceled'
        : session.status === 'complete'
          ? 'processing'
          : 'requires_payment_method',
    amountReceived: paid ? fromStripeAmount(session.amount_total ?? 0, session.currency ?? '') : 0,
    customerId: null,
    paymentMethodId: null,
    failureMessage: failed
      ? 'the payment did not go through'
      : session.status === 'expired'
        ? 'the payment page expired'
        : null,
    paymentIntentId: session.payment_intent,
  };
}
