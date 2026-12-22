import type { CreateRefundInput, Refund, StripeRefundResult } from '@amable/api-types';
import { fromStripeAmount } from '@amable/api-types/currencies';
import type { Context } from 'hono';
import { callCrm } from '../../crm/api/core';
import { CrmError } from '../../crm/errors';
import type { AppEnv } from '../../middleware';
import { StripeApiError } from './client';
import { commerceRuntime, openStripe } from './runtime';

/** CRM refunds are synced per Stripe refund ID, and only after Stripe succeeds. */
export async function refundOnStripe(
  c: Context<AppEnv>,
  orderId: string,
  data: CreateRefundInput,
): Promise<StripeRefundResult> {
  const idempotencyKey = data.idempotency_key;
  if (idempotencyKey === undefined) {
    throw new CrmError(
      'validation_failed',
      'a stable idempotency key is required for Stripe refunds',
      [{ path: 'idempotency_key', message: 'required' }],
    );
  }
  const account = await callCrm(c, 'stripe.account', {});
  if (account === null) throw new CrmError('conflict', 'Stripe is not connected');
  const plan = await callCrm(c, 'stripe.refundPlan', {
    orderId,
    paymentId: data.payment_id ?? null,
    amountMinor: data.amount_minor ?? null,
    expectedRefundableMinor: data.expected_refundable_minor ?? null,
    idempotencyKey,
    reason: data.reason ?? null,
  });
  const stripe = await openStripe(await commerceRuntime(c.env), account);
  for (const part of plan.parts) {
    const paymentIntent = await stripe.client.retrievePaymentIntent(part.paymentIntentId);
    if (paymentIntent.currency.toLowerCase() !== plan.currency.toLowerCase()) {
      await callCrm(c, 'stripe.refundSync', {
        refundId: null,
        paymentIntentId: part.paymentIntentId,
        currency: plan.currency,
        amountMinor: part.amountMinor,
        status: 'failed',
        reason: 'Stripe payment currency does not match the CRM payment',
        idempotencyKey,
      });
      throw new CrmError('conflict', 'Stripe payment currency does not match the CRM payment');
    }
  }
  const reason = data.reason ?? null;
  const recorded: Refund[] = [];
  const pending: string[] = [];
  for (const part of plan.parts) {
    let submitted = false;
    let firstSubmission = false;
    try {
      const state = await callCrm(c, 'stripe.refundPartStart', {
        idempotencyKey,
        paymentId: part.paymentId,
      });
      firstSubmission = state.action === 'submit';
      if (state.action === 'uncertain') {
        throw new CrmError(
          'conflict',
          'Stripe refund outcome is uncertain; reconcile it in Stripe before retrying',
        );
      }
      if (state.action === 'failed') {
        throw new CrmError('conflict', 'Stripe marked this refund request as failed');
      }
      if (state.action === 'succeeded' && state.part.refundId === null) {
        throw new CrmError('conflict', 'Stripe refund id is missing from the saved result');
      }
      if (state.action === 'retrieve' && state.part.refundId === null) {
        throw new CrmError(
          'conflict',
          'Stripe refund is pending without a remote id; reconcile it in Stripe',
        );
      }
      const refund =
        state.action === 'succeeded' || state.action === 'retrieve'
          ? await stripe.client.retrieveRefund(state.part.refundId!)
          : await (async () => {
              submitted = true;
              return stripe.client.createRefund(
                {
                  paymentIntent: part.paymentIntentId,
                  amount: part.amountMinor,
                  currency: plan.currency,
                  metadata: {
                    amable_order: orderId,
                    amable_payment: part.paymentId,
                    amable_refund_request: idempotencyKey,
                    ...(reason === null ? {} : { amable_reason: reason.slice(0, 500) }),
                  },
                },
                // The CRM pins the per-payment plan before making the first Stripe call.
                `amable-refund:${idempotencyKey}:${part.paymentId}`,
              );
            })();
      const refundPaymentIntent =
        typeof refund.payment_intent === 'string'
          ? refund.payment_intent
          : (refund.payment_intent?.id ?? null);
      if (refundPaymentIntent !== part.paymentIntentId) {
        throw new CrmError('conflict', 'Stripe returned a refund for a different payment');
      }
      const refundAmountMinor = fromStripeAmount(refund.amount, refund.currency ?? plan.currency);
      const { refund: synced } = await callCrm(c, 'stripe.refundSync', {
        refundId: refund.id,
        paymentIntentId: part.paymentIntentId,
        currency: refund.currency ?? plan.currency,
        amountMinor: refundAmountMinor,
        status: refund.status,
        reason,
        idempotencyKey,
      });
      if (refund.status === 'failed' || refund.status === 'canceled') {
        throw new CrmError(
          'conflict',
          `Stripe refused the refund${refund.failure_reason ? `: ${refund.failure_reason}` : ''}`,
        );
      }
      if (refundAmountMinor !== part.amountMinor) {
        throw new CrmError(
          'conflict',
          'Stripe refund amount differs from the confirmed amount; reconcile the order',
        );
      }
      if (synced !== null) recorded.push(synced);
      else if (refund.status === 'pending' || refund.status === 'requires_action')
        pending.push(refund.id);
    } catch (error) {
      if (
        submitted &&
        firstSubmission &&
        error instanceof StripeApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 409 &&
        error.status !== 429
      ) {
        try {
          await callCrm(c, 'stripe.refundSync', {
            refundId: null,
            paymentIntentId: part.paymentIntentId,
            currency: plan.currency,
            amountMinor: part.amountMinor,
            status: 'failed',
            reason,
            idempotencyKey,
          });
        } catch {
          // Keep the reservation if the CRM could not persist the definite provider failure.
        }
      }
      const done =
        recorded.length > 0
          ? ` (${String(recorded.length)} of ${String(plan.parts.length)} payments already refunded)`
          : '';
      if (error instanceof CrmError)
        throw new CrmError(error.code, `${error.message}${done}`, error.details);
      if (error instanceof StripeApiError)
        throw new CrmError('conflict', `Stripe: ${error.message}${done}`);
      throw new CrmError(
        'conflict',
        `Stripe did not answer${done}: check the payment in Stripe, the webhook records a refund made there`,
      );
    }
  }
  if (pending.length > 0) {
    return {
      status: 'pending',
      amount_minor: plan.parts.reduce((sum, part) => sum + part.amountMinor, 0),
      currency: plan.currency,
      pending_refund_ids: pending,
    };
  }
  const last = recorded.at(-1);
  if (last === undefined)
    throw new CrmError('conflict', `order ${plan.orderNumber} has nothing to refund on Stripe`);
  return { status: 'succeeded', refund: last };
}
