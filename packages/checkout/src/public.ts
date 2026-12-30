import { submissionMetaSchema } from '@amable/forms';
import { z } from 'zod';
import { isCountryCode } from './countries';
import type { StripeMethodChoice } from './payment-methods';
import { MAX_PARTICIPANTS, type AvailabilityState, type ItemAvailability } from './rules';
import type {
  BumpSkin,
  CheckoutContact,
  CheckoutField,
  CheckoutItemKind,
  CheckoutParticipants,
  CheckoutSettings,
  CheckoutStyle,
  PriceTier,
} from './schema';

/** Recurring terms of a subscription plan line. */
export interface PublicRecurring {
  readonly interval: 'day' | 'week' | 'month' | 'year';
  readonly interval_count: number;
  readonly trial_days: number;
  /** Charged once with the first payment. */
  readonly setup_fee_minor: number;
}

export interface PublicCheckoutItem {
  readonly id: string;
  readonly kind: CheckoutItemKind;
  readonly name: string;
  readonly description: string;
  readonly image_url: string;
  readonly unit_price_minor: number;
  readonly quantity: number;
  readonly preselected: boolean;
  readonly recurring: PublicRecurring | null;
  readonly min_quantity: number;
  readonly max_quantity: number | null;
  readonly quantity_step: number;
  readonly price_tiers: readonly PriceTier[];
  readonly sales: PublicSalesWindow;
}

/** Opening and closing instants (epoch ms) with the messages shown outside them. */
export interface PublicSalesWindow {
  readonly opens_at: number | null;
  readonly closes_at: number | null;
  readonly before_message: string;
  readonly after_message: string;
}

export interface PublicBump {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly image_url: string;
  readonly skin: BumpSkin;
  readonly position: 'below_items' | 'above_payment' | 'below_payment';
  readonly color: string;
  readonly checked: boolean;
  readonly unit_price_minor: number;
  /** Catalog price when the bump is discounted (shown struck through). */
  readonly regular_price_minor: number | null;
  readonly quantity: number;
}

/** What the widget receives: no CRM settings, no offer chain internals. */
export interface PublicCheckoutConfig {
  readonly id: string;
  readonly name: string;
  readonly tenant: string;
  readonly currency: string;
  readonly items: readonly PublicCheckoutItem[];
  readonly bumps: readonly PublicBump[];
  readonly fields: readonly CheckoutField[];
  readonly participants: CheckoutParticipants;
  readonly contact: CheckoutContact;
  readonly settings: Omit<
    CheckoutSettings,
    | 'allowed_domains'
    | 'first_offer'
    | 'offer_window_minutes'
    | 'sales'
    | 'seats'
    | 'confirmation_email'
  >;
  readonly sales: PublicSalesWindow & {
    readonly timezone: string;
    readonly sold_out_message: string;
    /** Minutes the seats stay reserved while paying; null: nothing sold here has a capacity. */
    readonly hold_minutes: number | null;
  };
  /** Something opens, closes or can sell out: the widget reads the availability. */
  readonly live: boolean;
  /** Private test link: Stripe test keys, nothing is written in the CRM. */
  readonly test: boolean;
  readonly style: CheckoutStyle;
  /** Post-purchase offers follow: the card is saved for one-click charges. */
  readonly offers_enabled: boolean;
  /** Null when the workspace has not connected Stripe: the widget shows an error. */
  readonly stripe_publishable_key: string | null;
  /**
   * Payment methods offered. `card_flow`: `element` pays in the page (Stripe
   * Payment Element); `redirect` sends the buyer to Stripe Checkout (Stripe
   * Managed Payments, Stripe is the merchant of record and adds the taxes).
   * Bank transfer is only offered for one-time purchases.
   */
  readonly payments: {
    readonly card: boolean;
    readonly bank_transfer: boolean;
    readonly card_flow: 'element' | 'redirect';
    /** Methods of the in-page payment (`card_flow: element`). */
    readonly stripe_methods: StripeMethodChoice;
  };
}

/** Where and how much the buyer of a bank transfer purchase pays. */
export interface BankTransferDetails {
  readonly holder: string;
  readonly iban: string;
  readonly bic: string;
  readonly bank_name: string;
  readonly instructions: string;
  /** Payment reference to write on the transfer: the order numbers. */
  readonly reference: string;
  readonly currency: string;
  /** Every order still to pay of the purchase (main order and accepted offers). */
  readonly orders: ReadonlyArray<{ readonly number: string; readonly total_minor: number }>;
  readonly total_minor: number;
}

// --------------------------------------------------------------- selection

export const selectionSchema = z.object({
  /** Picked item ids (`item_selection: one`: exactly one; `any`: the checked ones; `all`: ignored). */
  items: z.array(z.string().max(64)).max(20).default([]),
  /** Item id → quantity (`allow_quantity`). */
  quantities: z.record(z.string().max(64), z.number().int().min(1).max(999)).default({}),
  bumps: z.array(z.string().max(64)).max(5).default([]),
});
export type Selection = z.infer<typeof selectionSchema>;
export type SelectionInput = z.input<typeof selectionSchema>;

export interface QuoteLine {
  readonly name: string;
  readonly quantity: number;
  readonly subtotal_minor: number;
  readonly discount_minor: number;
  readonly total_minor: number;
  readonly kind: 'item' | 'bump' | 'setup_fee' | 'trial';
}

export interface Quote {
  readonly currency: string;
  /** Total already includes the applicable VAT when the checkout uses gross prices. */
  readonly prices_include_vat?: boolean;
  readonly lines: readonly QuoteLine[];
  readonly subtotal_minor: number;
  readonly discount_minor: number;
  readonly tax_minor: number;
  /** Charged now. */
  readonly total_minor: number;
  /** Subscription charged after this payment (or after the trial). */
  readonly recurring: {
    readonly amount_minor: number;
    readonly interval: PublicRecurring['interval'];
    readonly interval_count: number;
    readonly trial_days: number;
    /** Renewals still discounted by the promo code (null = all of them). */
    readonly discounted_periods: number | null;
    readonly discounted_amount_minor: number | null;
  } | null;
  readonly promo: {
    readonly code: string;
    readonly applied: boolean;
    readonly message: string | null;
  } | null;
  /** Automatic discounts applied (part of `discount_minor`, the rest is the promo code). */
  readonly discounts: ReadonlyArray<{ readonly label: string; readonly amount_minor: number }>;
}

// ----------------------------------------------------------------- session

const text = (max: number) => z.string().trim().max(max).default('');

export const buyerSchema = z.object({
  email: z.string().trim().max(254),
  given_name: text(100),
  family_name: text(100),
  phone: text(40),
  company_name: text(200),
  address: z
    .object({
      line1: text(200),
      line2: text(200),
      city: text(100),
      postal_code: text(20),
      region: text(100),
      country: z
        .string()
        .trim()
        .toUpperCase()
        .refine((v) => v === '' || isCountryCode(v), 'unknown country code')
        .default(''),
    })
    .default({ line1: '', line2: '', city: '', postal_code: '', region: '', country: '' }),
});
export type Buyer = z.infer<typeof buyerSchema>;
export type BuyerInput = z.input<typeof buyerSchema>;

/** Additional tax fields. Identity and address remain in the separate buyer object. */
export const billingProfileSchema = z.strictObject({
  customer_type: z.enum(['private', 'business']),
  company_name: text(200),
  tax_code: text(32),
  vat_number: text(32),
  vat_country: z
    .string()
    .trim()
    .toUpperCase()
    .refine((value) => value === '' || isCountryCode(value), 'unknown country code')
    .default(''),
  fiscal_id: text(64),
  delivery_method: z.enum(['pec', 'sdi']).default('sdi'),
  pec: text(254),
  sdi_code: text(7),
});
export type BillingProfile = z.infer<typeof billingProfileSchema>;

const submittedValues = z.record(
  z.string().max(64),
  z.union([
    z.string().max(10_000),
    z.number(),
    z.boolean(),
    z.array(z.string().max(200)).max(200),
    z.null(),
  ]),
);

export const sessionPayloadSchema = z.object({
  selection: selectionSchema.default({ items: [], quantities: {}, bumps: [] }),
  promo_code: z.string().trim().max(64).default(''),
  buyer: buyerSchema,
  billing: billingProfileSchema.optional(),
  values: submittedValues.default({}),
  /** One entry per person, in the order of `participantSlots`. */
  participants: z.array(submittedValues).max(MAX_PARTICIPANTS).default([]),
  tracking: z.record(z.string().max(64), z.string().max(500)).default({}),
  meta: submissionMetaSchema.default(() => submissionMetaSchema.parse({})),
  terms_accepted: z.boolean().default(false),
  payment_method: z.enum(['card', 'bank_transfer']).default('card'),
  /** Page the buyer comes back to from Stripe Checkout (redirect card flow); empty: `meta.page_url`. */
  return_url: z.string().max(2000).default(''),
  /** Opaque 256-bit token, generated by this widget before the first attempt for safe retries. */
  session_token: z
    .union([
      z.literal(''),
      z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      z.string().regex(/^[a-f0-9]{64}$/),
    ])
    .default(''),
  hp: z.string().max(500).default(''),
  elapsed_ms: z.number().int().min(0).max(86_400_000).default(0),
});
export type SessionPayload = z.infer<typeof sessionPayloadSchema>;
export type SessionPayloadInput = z.input<typeof sessionPayloadSchema>;

/** Buyer details sent while typing, before paying (abandoned cart, `settings.abandoned_cart`). */
export const leadPayloadSchema = z.object({
  selection: selectionSchema.default({ items: [], quantities: {}, bumps: [] }),
  promo_code: z.string().trim().max(64).default(''),
  buyer: buyerSchema.pick({ email: true, given_name: true, family_name: true, phone: true }),
  tracking: z.record(z.string().max(64), z.string().max(500)).default({}),
  meta: submissionMetaSchema.default(() => submissionMetaSchema.parse({})),
  hp: z.string().max(500).default(''),
});
export type LeadPayload = z.infer<typeof leadPayloadSchema>;
export type LeadPayloadInput = z.input<typeof leadPayloadSchema>;

export interface SessionResult {
  readonly session_token: string;
  /**
   * `payment`/`setup`: confirm with Stripe.js; `redirect`: go to `redirect_url`
   * (Stripe Checkout), which comes back with the token; `none` (nothing to
   * pay) and `bank_transfer` (order placed unpaid): call complete.
   */
  readonly intent: {
    readonly kind: 'payment' | 'setup' | 'none' | 'redirect' | 'bank_transfer';
    readonly client_secret: string | null;
    readonly redirect_url: string | null;
  };
  readonly quote: Quote;
}

/** Where the buyer goes next. `url: null` with `offer`: the hosted offer page; with `thank_you`: the built-in confirmation. */
export interface NextStep {
  readonly kind: 'offer' | 'thank_you';
  readonly url: string | null;
  /** The thank-you page can show the purchase (`thank_you_details`): its token is in the URL. */
  readonly details?: boolean;
}

export interface CompleteResult {
  /** `pending`: bank transfer purchase placed, waiting for the transfer (`bank_transfer` says where). */
  readonly status: 'paid' | 'processing' | 'failed' | 'pending';
  readonly message: string | null;
  readonly next: NextStep | null;
  readonly order_number: string | null;
  readonly success_message: string;
  readonly bank_transfer: BankTransferDetails | null;
  /** Purchase details of the built-in confirmation (`thank_you_details`). */
  readonly summary: PurchaseSummary | null;
}

/** State and seats of a checkout right now (never cached for long). */
export interface CheckoutAvailability {
  readonly state: AvailabilityState;
  readonly items: readonly ItemAvailability[];
  /** Order bumps that cannot be bought any more. */
  readonly sold_out_bumps: readonly string[];
}

export interface PurchaseAnswer {
  readonly label: string;
  readonly value: string;
}

/**
 * What the buyer sees of a purchase on the thank-you page. Read with a token
 * that only opens this view; email addresses and phone numbers stay out.
 */
export interface PurchaseSummary {
  readonly locale: string;
  readonly status: 'paid' | 'pending' | 'processing' | 'cancelled' | 'refunded';
  readonly order_number: string | null;
  readonly currency: string;
  readonly total_minor: number;
  readonly items: ReadonlyArray<{ readonly name: string; readonly quantity: number }>;
  readonly answers: readonly PurchaseAnswer[];
  readonly participants_title: string;
  readonly participants: ReadonlyArray<{
    readonly item: string;
    readonly answers: readonly PurchaseAnswer[];
  }>;
  /** Coordinates while the bank transfer is awaited. */
  readonly bank_transfer: BankTransferDetails | null;
}

// ------------------------------------------------------------------ offers

export interface OfferView {
  readonly key: string;
  readonly kind: 'upsell' | 'downsell';
  readonly title: string;
  readonly description: string;
  readonly image_url: string;
  readonly name: string;
  readonly currency: string;
  readonly amount_minor: number;
  readonly regular_amount_minor: number | null;
  readonly quantity: number;
  readonly recurring: PublicRecurring | null;
  readonly checkout_id: string;
  readonly locale: string;
  /** `bank_transfer`: accepting adds the offer to the transfer to make, nothing is charged. */
  readonly payment_method: 'card' | 'bank_transfer';
  /** `redirect`: accepting goes through Stripe Checkout (Managed Payments). */
  readonly card_flow: 'element' | 'redirect';
}

export type OfferState =
  | { readonly status: 'offer'; readonly offer: OfferView }
  | { readonly status: 'done'; readonly next: NextStep; readonly success_message: string };

export interface OfferActionResult {
  /**
   * `paid`: charged (or, bank transfer, added to the transfer to make);
   * `redirect`: pay on Stripe Checkout at `redirect_url`, which comes back to the page.
   */
  readonly status: 'paid' | 'requires_action' | 'failed' | 'declined' | 'redirect';
  readonly client_secret: string | null;
  readonly publishable_key: string | null;
  readonly message: string | null;
  readonly next: NextStep | null;
  readonly redirect_url: string | null;
}

export interface AddressSuggestion {
  readonly label: string;
  readonly line1: string;
  readonly street_number: string | null;
  readonly locality: string | null;
  readonly region: string | null;
  readonly postal_code: string | null;
  readonly country_code: string | null;
}
