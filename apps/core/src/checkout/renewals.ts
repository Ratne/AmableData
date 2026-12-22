import { fromStripeAmount } from '@amable/api-types/currencies';
import { sha256Hex } from '@amable/auth';
import type { CrmOpInput, CrmOpName, CrmOpOutput } from '../crm/ops';
import type { Env } from '../env';
import {
  StripeApiError,
  stripeChargeSettlementFacts,
  type StripePaymentIntent,
} from '../commerce/stripe/client';
import { commerceRuntime, openStripe } from '../commerce/stripe/runtime';

/** Synchronous TenantDb op as the system actor (throws on domain errors). */
export type TenantCall = <K extends CrmOpName>(op: K, input: CrmOpInput<K>) => CrmOpOutput<K>;

export interface RenewalRunResult {
  charged: number;
  failed: number;
}

function intentOutcome(intent: StripePaymentIntent): 'succeeded' | 'processing' | 'failed' | 'reconcile' {
  if (intent.status === 'succeeded') return 'succeeded';
  if (intent.status === 'requires_payment_method' || intent.status === 'canceled') return 'failed';
  if (intent.status === 'requires_action') return 'reconcile';
  return 'processing';
}

/**
 * Charges the renewal orders due now on the saved payment methods, off
 * session (run by the TenantDb alarm after billing). One idempotency key per
 * order and attempt: a run interrupted mid-way never charges twice.
 */
export async function runRenewalCharges(env: Env, call: TenantCall): Promise<RenewalRunResult> {
  const result: RenewalRunResult = { charged: 0, failed: 0 };
  const authorized = receiptGeneration(call);
  const due = call('commerce.chargesDue', {});
  if (due.length === 0) return result;
  const account = call('stripe.renewalAccount', {});
  if (account === null) {
    for (const charge of due) {
      call('commerce.chargeResult', {
        orderId: charge.orderId,
        attempt: charge.attempt,
        intentId: null,
        status: 'skipped',
        amountReceived: 0,
        failureMessage: null,
      });
    }
    return result;
  }
  const runtime = await commerceRuntime(env);
  const stripe = await openStripe(runtime, account);
  for (const charge of due) {
    const params = {
      amount: charge.amountMinor,
      currency: charge.currency,
      customer: charge.customerId,
      paymentMethod: charge.paymentMethodId,
      offSession: true,
      description: `Renewal ${charge.number}`,
      metadata: {
        amable_kind: 'renewal',
        amable_order: charge.orderId,
        amable_attempt: String(charge.attempt),
      },
    };
    const key = `renewal:${charge.orderId}:${String(charge.attempt)}`;
    const associatedData = `stripe-renewal-receipt:${account.tenant_id}:${key}`;
    const identity = account.verifiedAccountId ?? account.secret_enc;
    const requestHash = await sha256Hex(JSON.stringify([account.mode, identity, params]));
    const receiptEnc = charge.pending?.receipt_email_enc ?? null;
    const receiptEmail =
      authorized === null
        ? null
        : charge.pending === null
          ? charge.receiptEmail
          : receiptEnc === null
            ? null
            : await runtime.secretBox.decrypt(receiptEnc, associatedData);
    const preparedReceipt =
      charge.pending === null && receiptEmail !== null
        ? await runtime.secretBox.encrypt(receiptEmail, associatedData)
        : null;
    const currentAccount = call('stripe.renewalAccount', {});
    if (
      currentAccount?.secret_enc !== account.secret_enc ||
      currentAccount.mode !== account.mode ||
      currentAccount.verifiedAccountId !== account.verifiedAccountId
    ) {
      continue;
    }
    const reservation = call('commerce.prepareRenewalAttempt', {
      orderId: charge.orderId,
      attempt: charge.attempt,
      leaseUntil: charge.leaseUntil,
      amountMinor: charge.amountMinor,
      currency: charge.currency,
      customerId: charge.customerId,
      paymentMethodId: charge.paymentMethodId,
      requestHash,
      receiptGeneration: authorized,
      receiptEmailEnc: preparedReceipt,
    });
    if (reservation.kind === 'wait') continue;
    let intent: StripePaymentIntent;
    let failureMessage: string | null = null;
    try {
      intent =
        reservation.kind === 'retrieve'
          ? await stripe.client.retrievePaymentIntent(reservation.intentId)
          : await stripe.client.chargeSavedMethod(
              { ...params, receiptEmail: reservation.useReceipt ? receiptEmail : null },
              key,
            );
    } catch (error) {
      if (
        reservation.kind === 'charge' &&
        error instanceof StripeApiError &&
        error.error.type === 'idempotency_error' &&
        error.error.code !== 'idempotency_key_in_use'
      ) {
        // A conflicting request could be older than our local reservation.
        call('commerce.chargeResult', {
          orderId: charge.orderId,
          attempt: charge.attempt,
          intentId: null,
          status: 'reconcile',
          amountReceived: 0,
          failureMessage: null,
        });
        continue;
      }
      // Only a definitive card decline can advance the attempt. A mismatch, a lost response
      // or a server error may belong to a charge Stripe has already started.
      if (
        !(error instanceof StripeApiError) ||
        error.status !== 402 ||
        error.error.type !== 'card_error' ||
        error.error.payment_intent === null
      ) {
        continue;
      }
      intent = error.error.payment_intent;
      failureMessage = error.error.decline_code ?? error.error.message;
    }
    if (typeof intent.id !== 'string' || intent.id === '' || typeof intent.status !== 'string')
      continue;
    const outcome = intentOutcome(intent);
    const intentId = intent.id;
    const received = outcome === 'succeeded' ? fromStripeAmount(intent.amount_received, charge.currency) : 0;
    const message =
      failureMessage ??
      intent.last_payment_error?.decline_code ??
      intent.last_payment_error?.message ??
      null;
    if (outcome === 'succeeded' && (!Number.isSafeInteger(received) || received <= 0)) continue;
    let settlement: ReturnType<typeof stripeChargeSettlementFacts> = null;
    if (outcome === 'succeeded') {
      try {
        const stripeCharge =
          typeof intent.latest_charge === 'string'
            ? await stripe.client.retrieveCharge(intent.latest_charge)
            : intent.latest_charge;
        settlement = stripeCharge === null ? null : stripeChargeSettlementFacts(stripeCharge);
      } catch {
        settlement = null;
      }
      if (settlement === null) {
        call('commerce.chargeResult', {
          orderId: charge.orderId,
          attempt: charge.attempt,
          intentId,
          status: 'processing',
          amountReceived: 0,
          failureMessage: null,
        });
        continue;
      }
    }
    call('commerce.chargeResult', {
      orderId: charge.orderId,
      attempt: charge.attempt,
      intentId,
      status: outcome,
      amountReceived: received,
      failureMessage: message,
      ...(settlement === null
        ? {}
        : { paymentMethod: settlement.method, paidAt: settlement.paidAt }),
    });
    if (outcome === 'succeeded') result.charged += 1;
    else if (outcome === 'failed') result.failed += 1;
  }
  return result;
}

/** A missing or changed authorization only withholds the CRM address from the provider. */
function receiptGeneration(call: TenantCall): number | null {
  try {
    const state = call('workspace.outboundHold.status', {});
    return state.held ? null : state.generation;
  } catch {
    return null;
  }
}
