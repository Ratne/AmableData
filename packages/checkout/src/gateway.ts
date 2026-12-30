import type {
  AddressSuggestion,
  CheckoutAvailability,
  CompleteResult,
  LeadPayloadInput,
  OfferActionResult,
  OfferState,
  PublicCheckoutConfig,
  PurchaseSummary,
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
  /**
   * Public widget configuration of an active checkout (404 otherwise). `test`:
   * token of the private test link, which also opens drafts.
   */
  'checkout.config': {
    input: { checkoutId: string; test?: string };
    output: PublicCheckoutConfig;
  };
  'checkout.hosted': {
    input: { checkoutId: string; test?: string };
    output: { config: PublicCheckoutConfig; tenantName: string };
  };
  /**
   * What is on sale now and the seats left (checkout and landing blocks).
   * `token`: session of the purchase being paid, whose seats are not counted as taken.
   */
  'checkout.availability': {
    input: { checkoutId: string; test?: string; token?: string };
    output: CheckoutAvailability;
  };
  /** Purchase shown on the thank-you page (`SUMMARY_PARAM`). */
  'checkout.summary': {
    input: { token: string };
    output: PurchaseSummary;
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
      test?: string;
    };
    output: Quote;
  };
  /** Validates the buyer, upserts the contact, drafts the order and opens the Stripe intent. */
  'checkout.session': {
    input: { checkoutId: string; payload: SessionPayloadInput; test?: string };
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
    input: { checkoutId: string; q: string; country: string; lang: string; test?: string };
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
  'checkout.availability',
  'checkout.summary',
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

/** Query parameter of the thank-you page: read-only token of the purchase summary. */
export const SUMMARY_PARAM = 'amb_order';

/** Query parameter of the hosted page: token of the private test link. */
export const TEST_PARAM = 'test';

/** Set on the offer page Stripe Checkout comes back to: the key of the offer just paid there. */
export const OFFER_RETURN_PARAM = 'amb_offer';
