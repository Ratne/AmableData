import type {
  AddressSuggestion,
  CompleteResult,
  LeadPayloadInput,
  OfferActionResult,
  OfferState,
  PublicCheckoutConfig,
  Quote,
  SelectionInput,
  SessionPayloadInput,
  SessionResult,
} from './public';

/**
 * Edge ↔ core gateway ops of checkouts (structurally a `GatewayOpMap` of
 * @amable/api-types). The edge serves `/checkout.js` and `/c/:tenant/…`; the
 * core worker talks to Stripe and records the purchase in the TenantDb.
 */
export type CheckoutGatewayOps = {
  /** Public widget configuration of an active checkout (404 otherwise). */
  'checkout.config': {
    input: { checkoutId: string };
    output: PublicCheckoutConfig;
  };
  'checkout.hosted': {
    input: { checkoutId: string };
    output: { config: PublicCheckoutConfig; tenantName: string };
  };
  /**
   * Prices of a selection (taxes, promo code, recurring terms). Card payments
   * of a Managed Payments account leave the CRM taxes out (Stripe adds its own).
   */
  'checkout.quote': {
    input: {
      checkoutId: string;
      selection: SelectionInput;
      promoCode: string;
      paymentMethod?: 'card' | 'bank_transfer';
    };
    output: Quote;
  };
  /** Validates the buyer, upserts the contact, drafts the order and opens the Stripe intent. */
  'checkout.session': {
    input: { checkoutId: string; payload: SessionPayloadInput };
    output: SessionResult;
  };
  /** The buyer typed the email (abandoned cart on): saves the cart, no contact yet. */
  'checkout.lead': {
    input: { checkoutId: string; payload: LeadPayloadInput };
    output: { ok: true };
  };
  /** After Stripe.js confirmed: settles the purchase (the webhook does the same, whichever comes first). */
  'checkout.complete': {
    input: { token: string };
    output: CompleteResult;
  };
  /** Current post-purchase offer of a session. */
  'checkout.offer': {
    input: { token: string };
    output: OfferState;
  };
  /** One click: charges the saved payment method for the offer. */
  'checkout.offerAccept': {
    /** `returnUrl`: the offer page, where Stripe Checkout comes back (redirect card flow). */
    input: { token: string; offerKey: string; returnUrl?: string };
    output: OfferActionResult;
  };
  /** The buyer left the offer chain of a bank transfer purchase: send the summary email now. */
  'checkout.flushSummary': {
    input: { token: string };
    output: { sent: boolean };
  };
  /** After 3-D Secure of an accepted offer. */
  'checkout.offerConfirm': {
    input: { token: string; offerKey: string };
    output: OfferActionResult;
  };
  'checkout.offerDecline': {
    input: { token: string; offerKey: string };
    output: OfferActionResult;
  };
  /** Address suggestions for the buyer fields. */
  'checkout.address': {
    input: { checkoutId: string; q: string; country: string; lang: string };
    /** `attribution`: the credit the address provider's terms require, shown under the list. */
    output: { data: AddressSuggestion[]; attribution: string | null };
  };
  /** Stripe webhook (raw body + `Stripe-Signature`). */
  'checkout.stripeWebhook': {
    input: { payload: string; signature: string | null };
    output: { received: true };
  };
};

export const CHECKOUT_GATEWAY_OPS = [
  'checkout.config',
  'checkout.hosted',
  'checkout.quote',
  'checkout.session',
  'checkout.lead',
  'checkout.complete',
  'checkout.offer',
  'checkout.offerAccept',
  'checkout.offerConfirm',
  'checkout.offerDecline',
  'checkout.flushSummary',
  'checkout.address',
  'checkout.stripeWebhook',
] as const satisfies ReadonlyArray<keyof CheckoutGatewayOps>;

/** Query parameter carrying the session token across post-purchase pages. */
export const SESSION_PARAM = 'amb_cs';

/** Set on the offer page Stripe Checkout comes back to: the key of the offer just paid there. */
export const OFFER_RETURN_PARAM = 'amb_offer';
