import {
  CHECKOUT_STRINGS,
  hiddenBySelection,
  MAX_PARTICIPANTS,
  participantSlots,
  paymentMethodTypesFor,
  resolveCheckoutLocale,
  selectionSchema,
  sessionPayloadSchema,
  quantityRulesOf,
  type BillingProfile,
  type CheckoutAvailability,
  type CheckoutDefinition,
  type CheckoutLocale,
  type CompleteResult,
  type NextStep,
  type PublicCheckoutConfig,
  type Quote,
  type Selection,
  type SelectionInput,
  type SessionPayloadInput,
  type StripePaymentMethodType,
} from '@amable/checkout';
import {
  formDefinitionSchema,
  TRACKING_PARAMS,
  validateSubmission,
  type FormField,
  type FormDefinition,
  type SubmissionValues,
} from '@amable/forms';
import { resolveLocale } from '@amable/i18n/locale';
import type { CrmContext } from '../crm/context';
import { CrmError, invalidMany } from '../crm/errors';
import { parseJson } from '../crm/util';
import { getSettings } from '../commerce/settings';
import { recordedStripePaymentMethod } from '../commerce/stripe/client';
import {
  checkoutVatMappingComplete,
  checkoutVatRateBps,
  currentFattureInCloudConfig,
  fattureInCloudConfigAtRevision,
  saveCheckoutOrderBillingProfile,
  type FattureInCloudBillingProfile,
} from '../commerce/fattureincloud';
import {
  createOrderRow,
  deleteOrder,
  finalizeDraftRow,
  replaceDraftLines,
  restoreDraft,
} from '../commerce/orders';
import { recordPayment } from '../commerce/payments';
import { getOrderRow } from '../commerce/rows';
import { startCheckoutSubscription } from '../commerce/subscriptions';
import { bankAccountById } from '../commerce/bank-accounts';
import type { CheckoutLine } from '../commerce/stripe/client';
import {
  readStripeAccount,
  readStripeTestAccount,
  settledPaymentDomains,
  type StoredStripeAccount,
} from '../commerce/stripe/account';
import { unsafeMappings } from '../forms/forms';
import { applyToContact } from '../forms/mapping';
import { buyerFields, customFields } from './buyer-fields';
import { bankSnapshot, bankTransferDetails, scheduleSummary } from './bank-transfer';
import { scheduleConfirmation } from './confirmation';
import { checkoutDetails, completionSummary } from './details';
import { convertLead, linkLeadSession } from './leads';
import { tagBuyer } from './paid-hooks';
import {
  activeCheckoutRow,
  getCheckoutRow,
  storedCheckoutDefinition,
  testCheckoutRow,
  type CheckoutRow,
} from './checkouts';
import {
  assertOnSale,
  assertSeats,
  availabilityOf,
  holdUntil,
  isLive,
  keepSeatsForTransfer,
  publicWindow,
  setSeatsUntil,
} from './seats';
import {
  assertSameCurrency,
  buildCart,
  priceCart,
  recurringOf,
  resolveCatalog,
  withoutTaxes,
  type Cart,
  type PricedCart,
} from './pricing';
import { nextTestPurge, purgeTests } from './test-mode';

export { buyerFields } from './buyer-fields';

/** Unpaid sessions can be resumed for this long. */
export const OPEN_SESSION_TTL_MS = 2 * 3_600_000;
/** After this, an unpaid session is expired and its draft order removed. */
export const SESSION_CLEANUP_MS = 86_400_000;
/** Expired sessions are kept this long for a late payment, then deleted. */
export const EXPIRED_SESSION_RETENTION_MS = 30 * 86_400_000;

const EU_VAT_COUNTRIES = new Set([
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
]);

function billingIssues(billing: BillingProfile | undefined, country: string) {
  const issues: Array<{ path: string; message: string }> = [];
  type BillingTextField =
    'company_name' | 'tax_code' | 'vat_number' | 'fiscal_id' | 'pec' | 'sdi_code';
  const add = (field: string, message: string) =>
    issues.push({ path: `billing_${field}`, message });
  if (billing === undefined) return [{ path: 'billing', message: 'required' }];
  const value = (field: BillingTextField) => billing[field].trim();
  const required = (field: BillingTextField) => {
    if (value(field) === '') add(field, 'required');
  };
  if (billing.customer_type === 'business') {
    required('company_name');
    if (country === 'IT') {
      required('vat_number');
      if (value('vat_number') !== '' && !/^\d{11}$/.test(value('vat_number')))
        add('vat_number', 'invalid_value');
      if (value('tax_code') !== '' && !/^[A-Za-z0-9]{16}$/.test(value('tax_code')))
        add('tax_code', 'invalid_value');
      if (billing.delivery_method === 'pec') {
        required('pec');
        if (value('pec') !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value('pec')))
          add('pec', 'invalid_email');
      } else {
        required('sdi_code');
        if (value('sdi_code') !== '' && !/^[A-Za-z0-9]{7}$/.test(value('sdi_code')))
          add('sdi_code', 'invalid_value');
      }
    } else if (EU_VAT_COUNTRIES.has(country)) {
      required('vat_number');
      if (!EU_VAT_COUNTRIES.has(billing.vat_country)) add('vat_country', 'invalid_value');
      if (
        value('vat_number') !== '' &&
        !/^[A-Za-z0-9][A-Za-z0-9 .-]{1,31}$/.test(value('vat_number'))
      )
        add('vat_number', 'invalid_value');
    } else {
      required('fiscal_id');
    }
  } else if (country === 'IT') {
    required('tax_code');
    if (value('tax_code') !== '' && !/^[A-Za-z0-9]{16}$/.test(value('tax_code')))
      add('tax_code', 'invalid_value');
  }
  return issues;
}

/** Buyer data the ad platforms match server-side conversions on. */
export interface AdMeta {
  fbp: string;
  fbc: string;
  ttp: string;
  ip: string;
  user_agent: string;
}

export type SessionStatus = 'open' | 'processing' | 'paid' | 'completed' | 'expired';

export interface SessionRow {
  id: string;
  checkout_id: string;
  token_hash: string;
  status: SessionStatus;
  contact_id: string | null;
  order_id: string | null;
  currency: string;
  amount_minor: number;
  selection: string;
  field_values: string;
  tracking: string;
  billing_country: string | null;
  billing_customer_type: 'private' | 'business' | null;
  billing_config_revision: string | null;
  billing_ad_key: string | null;
  billing_protected_data: string | null;
  payment_attempt_fingerprint: string | null;
  visitor_id: string | null;
  page_url: string | null;
  locale: string | null;
  /** `AdMeta` JSON: ad cookies, IP and user agent of the buyer, for server-side conversions. */
  ad_meta: string | null;
  payment_attempt_lock: string | null;
  payment_attempt_lock_until: number | null;
  /** `checkout`: a Stripe Checkout Session (Managed Payments), `intent_id` is its id. */
  intent_kind: 'payment' | 'setup' | 'checkout' | null;
  intent_id: string | null;
  payment_method: 'card' | 'bank_transfer';
  /** `BankSnapshot` JSON of a bank transfer purchase. */
  bank_details: string | null;
  summary_email_due_at: number | null;
  summary_email_sent_at: number | null;
  /** Workspace the emails are sent for (null: opened before the confirmation email existed). */
  tenant_id: string | null;
  /** Hash of the read-only token of the thank-you page. */
  summary_hash: string | null;
  confirmation_due_at: number | null;
  confirmation_sent_at: number | null;
  stripe_customer_id: string | null;
  stripe_payment_method_id: string | null;
  current_offer: string | null;
  pending_offer: string | null;
  pending_intent_id: string | null;
  offer_attempts: number;
  offers: string;
  last_error: string | null;
  expires_at: number;
  paid_at: number | null;
  completed_at: number | null;
  created_at: number;
  updated_at: number;
}

/** What the purchase will create once paid (kept on the session between the steps). */
export interface SessionPlan {
  selection: Selection;
  promoCode: string;
  subscription: {
    planId: string;
    quantity: number;
    unitPriceMinor: number;
    discount: {
      promoId: string;
      code: string;
      kind: 'percent' | 'fixed';
      percentBps: number | null;
      amountMinor: number | null;
      periodsLeft: number | null;
    } | null;
  } | null;
}

export interface OfferRecord {
  key: string;
  outcome: 'accepted' | 'declined' | 'failed';
  order_id: string | null;
  at: number;
}

export function sessionPlanOf(row: SessionRow): SessionPlan {
  return parseJson<SessionPlan>(row.selection, {
    selection: { items: [], quantities: {}, bumps: [] },
    promoCode: '',
    subscription: null,
  });
}

export function offersOf(row: SessionRow): OfferRecord[] {
  return parseJson<OfferRecord[]>(row.offers, []);
}

export function trackingOf(row: SessionRow): Record<string, string> {
  return parseJson<Record<string, string>>(row.tracking, {});
}

export function sessionByToken(ctx: CrmContext, tokenHash: string): SessionRow {
  const row = ctx.db.all<SessionRow>(
    `SELECT * FROM crm_checkout_sessions WHERE token_hash = ?`,
    tokenHash,
  )[0];
  if (row === undefined) throw new CrmError('not_found', 'checkout session not found');
  return row;
}

export function sessionById(ctx: CrmContext, id: string): SessionRow {
  const row = ctx.db.all<SessionRow>(`SELECT * FROM crm_checkout_sessions WHERE id = ?`, id)[0];
  if (row === undefined) throw new CrmError('not_found', 'checkout session not found');
  return row;
}

export function ficBillingProfileOf(session: SessionRow): FattureInCloudBillingProfile | null {
  if (
    session.billing_config_revision === null ||
    session.billing_country === null ||
    session.billing_customer_type === null
  )
    return null;
  return {
    revision: session.billing_config_revision,
    country: session.billing_country,
    customerType: session.billing_customer_type,
    adKey: session.billing_ad_key,
    protectedData: session.billing_protected_data,
  };
}

export function localeOf(d: CheckoutDefinition, browserLocale: string | null): CheckoutLocale {
  return resolveCheckoutLocale(
    d.settings.locale,
    browserLocale === null || browserLocale === '' ? [] : [browserLocale],
  );
}

// --------------------------------------------------------------- public config

/** The checkout a buyer opens: an active one or, with the token of its test link, a draft too. */
function openedCheckoutRow(ctx: CrmContext, checkoutId: string, testHash?: string): CheckoutRow {
  return testHash === undefined
    ? activeCheckoutRow(ctx, checkoutId)
    : testCheckoutRow(ctx, checkoutId, testHash);
}

/** Account the card payments go to: the test link uses the test keys, always in the page. */
function paymentAccount(ctx: CrmContext, testHash?: string): StoredStripeAccount | null {
  return testHash === undefined ? readStripeAccount(ctx) : readStripeTestAccount(ctx);
}

export function checkoutPublic(
  ctx: CrmContext,
  input: { checkoutId: string; testHash?: string },
): {
  config: Omit<PublicCheckoutConfig, 'tenant'>;
  allowedDomains: string[];
  paymentDomains: string[];
} {
  const test = input.testHash !== undefined;
  const row = openedCheckoutRow(ctx, input.checkoutId, input.testHash);
  const d = storedCheckoutDefinition(row);
  const catalog = resolveCatalog(ctx, d, getSettings(ctx).default_currency);
  const {
    allowed_domains,
    first_offer,
    offer_window_minutes: _window,
    sales,
    seats,
    confirmation_email: _email,
    ...settings
  } = d.settings;
  const buyerContact = d.settings.billing_enabled
    ? { ...d.contact, name: 'required' as const, address: 'required' as const }
    : d.contact;
  const stripe = paymentAccount(ctx, input.testHash);
  const entries = [...catalog.items, ...catalog.bumps];
  return {
    config: {
      id: row.id,
      name: row.name,
      currency: catalog.currency,
      items: catalog.items.flatMap((e) => {
        const item = d.items.find((i) => i.id === e.id);
        if (item === undefined) return [];
        return {
          id: e.id,
          kind: item.kind,
          name: e.name,
          description: e.description,
          image_url: e.imageUrl,
          unit_price_minor: e.unitPriceMinor,
          quantity: e.quantity,
          preselected: e.preselected,
          recurring: recurringOf(e),
          ...quantityRulesOf(item, d.participants),
          price_tiers: item.price_tiers,
          sales: publicWindow(item, sales.timezone),
        };
      }),
      bumps: catalog.bumps.map((e) => {
        const bump = d.bumps.find((b) => b.id === e.id);
        return {
          id: e.id,
          title: bump?.title ?? e.name,
          description: e.description,
          image_url: e.imageUrl,
          skin: bump?.skin ?? 'classic',
          position: bump?.position ?? 'above_payment',
          color: bump?.color ?? '',
          checked: e.preselected,
          unit_price_minor: e.unitPriceMinor,
          regular_price_minor: e.regularPriceMinor > e.unitPriceMinor ? e.regularPriceMinor : null,
          quantity: e.quantity,
        };
      }),
      fields: customFields(d, buyerFields(buyerContact, 'en')),
      participants: d.participants,
      contact: buyerContact,
      settings,
      sales: {
        ...publicWindow(sales, sales.timezone),
        timezone: sales.timezone,
        sold_out_message: sales.sold_out_message,
        hold_minutes: entries.some((e) => e.plan === null && e.product.capacity !== null)
          ? seats.hold_minutes
          : null,
      },
      live: isLive(d, catalog),
      test,
      style: d.style,
      offers_enabled: first_offer !== '' && !test,
      stripe_publishable_key: stripe?.publishable_key ?? null,
      payments: {
        card: d.payments.card && !(d.settings.billing_enabled && stripe?.managed === true),
        bank_transfer: bankTransferAvailable(ctx, d),
        card_flow: stripe?.managed === true ? 'redirect' : 'element',
        stripe_methods: d.payments.stripe_methods,
      },
    },
    allowedDomains: allowed_domains,
    paymentDomains: stripe === null ? [] : settledPaymentDomains(ctx, stripe.publishable_key),
  };
}

export function checkoutAvailability(
  ctx: CrmContext,
  input: { checkoutId: string; testHash?: string; tokenHash?: string },
): CheckoutAvailability {
  const row = openedCheckoutRow(ctx, input.checkoutId, input.testHash);
  const d = storedCheckoutDefinition(row);
  const catalog = resolveCatalog(ctx, d, getSettings(ctx).default_currency);
  const purchase =
    input.tokenHash === undefined
      ? undefined
      : ctx.db.all<Pick<SessionRow, 'order_id' | 'created_at'>>(
          `SELECT order_id, created_at FROM crm_checkout_sessions WHERE token_hash = ? AND checkout_id = ? AND status = 'open'`,
          input.tokenHash,
          row.id,
        )[0];
  return availabilityOf(ctx, d, catalog, input.testHash !== undefined, purchase ?? null);
}

function bankTransferAvailable(ctx: CrmContext, d: CheckoutDefinition): boolean {
  const bank = d.payments.bank_transfer;
  return bank.enabled && bankAccountById(ctx, bank.account_id) !== null;
}

export function cartOf(
  ctx: CrmContext,
  row: CheckoutRow,
  selection: Selection,
  locale: CheckoutLocale,
) {
  const d = storedCheckoutDefinition(row);
  const catalog = resolveCatalog(ctx, d, getSettings(ctx).default_currency);
  // A product may have changed currency after the checkout was saved.
  assertSameCurrency(catalog);
  return { d, catalog, cart: buildCart(d, catalog, selection, locale) };
}

/** Card payments of a Managed Payments account: Stripe is the seller and charges the taxes. */
function paidWithManagedPayments(
  ctx: CrmContext,
  method: 'card' | 'bank_transfer',
  testHash?: string,
): boolean {
  return method === 'card' && paymentAccount(ctx, testHash)?.managed === true;
}

export function checkoutQuote(
  ctx: CrmContext,
  input: {
    checkoutId: string;
    selection: SelectionInput;
    promoCode: string;
    locale: string | null;
    paymentMethod?: 'card' | 'bank_transfer';
    testHash?: string;
  },
): Quote {
  const row = openedCheckoutRow(ctx, input.checkoutId, input.testHash);
  const selection = selectionSchema.parse(input.selection);
  const d = storedCheckoutDefinition(row);
  const locale = localeOf(d, input.locale);
  const { catalog, cart } = cartOf(ctx, row, selection, locale);
  // No card on this checkout: bank transfer whatever the (older) widget sends.
  const method = d.payments.card ? (input.paymentMethod ?? 'card') : 'bank_transfer';
  return priceCart(ctx, {
    cart: paidWithManagedPayments(ctx, method, input.testHash)
      ? { ...cart, lines: withoutTaxes(cart.lines) }
      : cart,
    currency: catalog.currency,
    contactId: '',
    promoCode: d.settings.promo_codes ? input.promoCode : '',
    at: ctx.now(),
    strictPromo: false,
    discounts: d.discounts,
    stackPromo: d.settings.discounts_stack_promo,
    pricesIncludeVat: d.settings.billing_enabled,
  }).quote;
}

// ------------------------------------------------------------------- session

export interface PrepareResult {
  sessionId: string;
  /** The session of the previous attempt was reused (its token stays valid). */
  reused: boolean;
  /** The caller's token was used for this new session and should stay stable across retries. */
  keepProvidedToken: boolean;
  /** Claim token for all work performed outside the tenant transaction. */
  attemptId: string;
  contactId: string;
  email: string;
  name: string;
  orderId: string | null;
  orderNumber: string | null;
  amountMinor: number;
  currency: string;
  /**
   * `redirect`: Stripe Checkout with Managed Payments (`lines`);
   * `bank_transfer`: nothing goes to Stripe, the order is placed unpaid.
   */
  intentKind: 'payment' | 'setup' | 'none' | 'redirect' | 'bank_transfer';
  /** The payment method is kept for renewals or one-click offers. */
  save: boolean;
  /** `payment_method_types` of the intent; null: the methods of the Stripe dashboard. */
  methodTypes: StripePaymentMethodType[] | null;
  customerId: string | null;
  intentId: string | null;
  previousIntentKind: SessionRow['intent_kind'];
  description: string;
  /** Lines of the Stripe Checkout Session (`redirect` only). */
  lines: CheckoutLine[];
  /** Until when the seats are reserved (null: nothing bought has a capacity). */
  seatsUntil: number | null;
  quote: Quote;
}

/**
 * Order lines for a Managed Payments Checkout Session: one per order line at
 * its final amount (discounts included) with the product tax code. When the
 * lines do not add up to the order total, one line for the whole order.
 */
export function checkoutLinesOf(
  ctx: CrmContext,
  orderId: string,
  description: string,
): CheckoutLine[] {
  const order = getOrderRow(ctx, orderId);
  const fallbackCode = readStripeAccount(ctx)?.default_tax_code ?? '';
  const items = ctx.db.all<{
    name: string;
    quantity: number;
    total_minor: number;
    tax_code: string | null;
  }>(
    `SELECT i.name, i.quantity, i.total_minor, p.stripe_tax_code AS tax_code
     FROM crm_order_items i LEFT JOIN crm_products p ON p.id = i.product_id
     WHERE i.order_id = ? ORDER BY i.position`,
    orderId,
  );
  const lines: CheckoutLine[] = items
    .filter((i) => i.total_minor > 0)
    .map((i) => ({
      name: i.quantity === 1 ? i.name : `${i.name} × ${String(i.quantity)}`,
      amount: i.total_minor,
      taxCode: i.tax_code !== null && i.tax_code !== '' ? i.tax_code : fallbackCode,
    }));
  if (order.shipping_minor > 0)
    lines.push({ name: 'Shipping', amount: order.shipping_minor, taxCode: '' });
  const sum = lines.reduce((total, l) => total + l.amount, 0);
  return sum === order.total_minor
    ? lines
    : [{ name: description, amount: order.total_minor, taxCode: fallbackCode }];
}

function tidyValues(values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) if (v !== null) out[k] = v;
  return out;
}

export function trackingFrom(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of TRACKING_PARAMS) {
    const value = raw[key];
    if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim().slice(0, 255);
  }
  return out;
}

function buyerForm(d: CheckoutDefinition, fields: FormField[]): FormDefinition {
  const result = formDefinitionSchema.safeParse({
    fields,
    crm: {
      create_contacts: true,
      // Tags wait for the payment (settleRow): a declined card leaves none.
      tag_ids: [],
      lead_source_id: d.crm.lead_source_id,
      owner_id: d.crm.owner_id,
      update_policy: d.crm.update_policy,
    },
  });
  if (!result.success) throw new CrmError('conflict', 'this checkout is not configured correctly');
  return result.data;
}

function applyBuyer(
  ctx: CrmContext,
  checkout: CheckoutDefinition,
  definition: FormDefinition,
  values: SubmissionValues,
  tracking: Record<string, string>,
): string {
  const unsafe = unsafeMappings(ctx, checkout.fields);
  const unsafeKeys = new Set(unsafe.map((field) => field.key));
  const result = applyToContact(
    ctx,
    definition,
    values,
    tracking,
    definition.fields.filter((field) => unsafeKeys.has(field.key)),
  );
  const skipped = unsafe.filter((field) => Object.hasOwn(values, field.key));
  if (skipped.length > 0) {
    console.warn('[checkout] incompatible sensitive mappings skipped', {
      fields: skipped.map((field) => field.key),
    });
  }
  if (result.contactId === null) {
    throw invalidMany([{ path: 'buyer.email', message: 'the email is required' }]);
  }
  if (result.created) {
    ctx.db.run(`UPDATE crm_contacts SET source_type = 'checkout' WHERE id = ?`, result.contactId);
  }
  return result.contactId;
}

export function upsertBuyer(
  ctx: CrmContext,
  d: CheckoutDefinition,
  fields: FormField[],
  values: SubmissionValues,
  tracking: Record<string, string>,
): string {
  return applyBuyer(ctx, d, buyerForm(d, fields), values, tracking);
}

/**
 * Validates the buyer and the selection, upserts the contact (with the
 * attribution of the visit), drafts the order and opens (or reuses) the
 * session. The worker then creates the Stripe intent for `amountMinor`.
 */
export function prepareCheckoutSession(
  ctx: CrmContext,
  input: {
    checkoutId: string;
    payload: SessionPayloadInput;
    tokenHash: string;
    fallbackTokenHash: string;
    existingTokenHash: string | null;
    attemptFingerprint?: string;
    billingPrivateData?: { adKey: string; ciphertext: string } | null;
    tenantId?: string;
    /** Hashes of the thank-you page token, for the caller's session token and for the fallback one. */
    summaryHash?: string;
    fallbackSummaryHash?: string;
    /** Private test link: the caller rolls everything back (`testPurchase`). */
    testHash?: string;
  },
): PrepareResult {
  const payload = sessionPayloadSchema.parse(input.payload);
  const row = openedCheckoutRow(ctx, input.checkoutId, input.testHash);
  const d = storedCheckoutDefinition(row);
  const chosen = payload.payment_method;
  if (chosen === 'bank_transfer' && !bankTransferAvailable(ctx, d)) {
    throw invalidMany([
      { path: 'payment_method', message: 'bank transfer is not available for this checkout' },
    ]);
  }
  if (chosen === 'card' && !d.payments.card) {
    throw invalidMany([
      { path: 'payment_method', message: 'card payments are not available for this checkout' },
    ]);
  }
  const stripe = paymentAccount(ctx, input.testHash);
  if (chosen === 'card' && stripe === null)
    throw new CrmError('conflict', 'payments are not configured');
  const managed = paidWithManagedPayments(ctx, chosen, input.testHash);
  const locale = localeOf(d, payload.meta.locale);
  const now = ctx.now();
  let keepProvidedToken = payload.session_token !== '';

  let existing: SessionRow | null = null;
  if (input.existingTokenHash !== null) {
    const tokenRow =
      ctx.db.all<SessionRow>(
        `SELECT * FROM crm_checkout_sessions WHERE token_hash = ?`,
        input.existingTokenHash,
      )[0] ?? null;
    if (
      tokenRow !== null &&
      (tokenRow.checkout_id !== row.id || tokenRow.status !== 'open' || tokenRow.expires_at < now)
    ) {
      if (tokenRow.status === 'paid' || tokenRow.status === 'completed') {
        throw new CrmError('conflict', 'this purchase is already paid');
      }
      existing = null;
      keepProvidedToken = false;
    } else {
      existing = tokenRow;
    }
    if (
      existing !== null &&
      existing.payment_attempt_lock !== null &&
      existing.payment_attempt_lock_until !== null &&
      existing.payment_attempt_lock_until > now
    ) {
      throw new CrmError('conflict', 'another checkout attempt is already being prepared');
    }
  }

  const built = cartOf(ctx, row, payload.selection, locale);
  let seatsLimited = false;
  if (input.testHash === undefined) {
    // Before anything is written: a sold out purchase leaves no contact behind.
    assertOnSale(ctx, d, built.cart, existing?.created_at ?? null);
    seatsLimited = assertSeats(
      ctx,
      [...built.catalog.items, ...built.catalog.bumps],
      built.cart.lines,
      existing?.order_id ?? null,
    );
  }

  const buyerContact = d.settings.billing_enabled
    ? { ...d.contact, name: 'required' as const, address: 'required' as const }
    : d.contact;
  const builtins = buyerFields(buyerContact, locale);
  const form = buyerForm(d, [...builtins, ...customFields(d, builtins)]);
  const b = payload.buyer;
  const raw: Record<string, unknown> = {
    ...tidyValues(payload.values),
    email: b.email,
    given_name: b.given_name,
    family_name: b.family_name,
    phone: b.phone,
    company_name: b.company_name,
    address_line1: b.address.line1,
    address_line2: b.address.line2,
    address_city: b.address.city,
    address_postal_code: b.address.postal_code,
    address_region: b.address.region,
    address_country: b.address.country,
  };
  const checked = validateSubmission(form, raw, hiddenBySelection(d.fields, built.cart.items));
  const issues: Array<{ path: string; message: string }> = checked.ok
    ? []
    : Object.entries(checked.errors).map(([key, code]) => ({
        path: `values.${key}`,
        message: code,
      }));
  const slots = participantSlots(d.participants, built.cart.items);
  if (slots.length > MAX_PARTICIPANTS) {
    throw invalidMany([{ path: 'selection.quantities', message: 'too many participants' }]);
  }
  const people = slots.map((itemId, i) => {
    const answers = validateSubmission(d.participants, tidyValues(payload.participants[i] ?? {}));
    if (!answers.ok) {
      issues.push(
        ...Object.entries(answers.errors).map(([key, code]) => ({
          path: `participants.${String(i)}.${key}`,
          message: code,
        })),
      );
    }
    return { itemId, values: answers.ok ? answers.values : {} };
  });
  if (d.settings.terms_url !== '' && !payload.terms_accepted) {
    issues.push({ path: 'terms_accepted', message: 'required' });
  }
  if (d.settings.billing_enabled) issues.push(...billingIssues(payload.billing, b.address.country));
  else if (payload.billing !== undefined || input.billingPrivateData != null)
    issues.push({ path: 'billing', message: 'invalid_value' });
  if (!checked.ok || issues.length > 0) throw invalidMany(issues);
  const ficConfig = d.settings.billing_enabled ? currentFattureInCloudConfig(ctx) : null;
  if (d.settings.billing_enabled && (ficConfig === null || input.billingPrivateData == null)) {
    throw new CrmError('conflict', 'Fatture in Cloud billing is not ready for this checkout');
  }
  const billingTaxRateBps =
    ficConfig === null || payload.billing === undefined
      ? undefined
      : checkoutVatRateBps(ficConfig.config, {
          country: b.address.country,
          customerType: payload.billing.customer_type,
        });
  if (
    ficConfig !== null &&
    payload.billing !== undefined &&
    !checkoutVatMappingComplete(ficConfig.config, {
      country: b.address.country,
      customerType: payload.billing.customer_type,
    })
  ) {
    throw new CrmError(
      'conflict',
      'Fatture in Cloud VAT mappings are incomplete for this billing country',
    );
  }

  const tracking = trackingFrom(payload.tracking);
  const catalog = built.catalog;
  const mixedBillingTaxClasses = new Set(built.cart.lines.map((line) => line.taxRateBps)).size > 1;
  if (d.settings.billing_enabled && mixedBillingTaxClasses) {
    throw new CrmError(
      'conflict',
      'Fatture in Cloud requires one product VAT class per billed order',
    );
  }
  const cart = managed ? { ...built.cart, lines: withoutTaxes(built.cart.lines) } : built.cart;
  const recurring = cart.plan !== null && cart.plan.plan !== null;
  if (recurring && chosen === 'bank_transfer') {
    throw invalidMany([
      { path: 'payment_method', message: 'subscriptions cannot be paid by bank transfer' },
    ]);
  }
  if (recurring && managed) {
    throw new CrmError('conflict', 'subscriptions cannot be sold with Stripe Managed Payments');
  }
  const contactId = applyBuyer(ctx, d, form, checked.values, tracking);
  const promoCode = d.settings.promo_codes ? payload.promo_code : '';
  const priced = priceCart(ctx, {
    cart,
    currency: catalog.currency,
    contactId,
    promoCode,
    at: now,
    strictPromo: true,
    discounts: d.discounts,
    stackPromo: d.settings.discounts_stack_promo,
    pricesIncludeVat: d.settings.billing_enabled,
    taxRateBps: billingTaxRateBps,
  });

  const sessionId = existing?.id ?? ctx.newId();
  const orderId = writeDraft(ctx, {
    row,
    cart,
    priced,
    contactId,
    sessionId,
    existing,
    payload,
    promoCode,
    tracking,
    pricesIncludeVat: d.settings.billing_enabled,
  });
  const order = orderId === null ? null : getOrderRow(ctx, orderId);
  const amount = order?.total_minor ?? 0;
  const plan = sessionPlan(payload.selection, promoCode, cart, priced);
  // A free purchase has nothing to transfer: it settles as a card one.
  const method = amount > 0 ? chosen : 'card';
  const save =
    method === 'card' &&
    !managed &&
    (plan.subscription !== null || (d.settings.first_offer !== '' && input.testHash === undefined));
  const intentKind: PrepareResult['intentKind'] =
    amount > 0
      ? method === 'bank_transfer'
        ? 'bank_transfer'
        : managed
          ? 'redirect'
          : 'payment'
      : plan.subscription !== null
        ? 'setup'
        : 'none';
  if (ficConfig !== null && (amount > 0 || save || intentKind === 'redirect')) {
    const ficPayments = ficConfig.config.payments;
    const requiredPaymentMethods: Array<keyof typeof ficPayments> =
      method === 'bank_transfer'
        ? ['bank_transfer']
        : d.payments.stripe_methods.mode === 'automatic'
          ? ['card', 'paypal', 'direct_debit', 'other']
          : (
              paymentMethodTypesFor(d.payments.stripe_methods, save || intentKind === 'setup') ?? []
            ).map(recordedStripePaymentMethod);
    const missingPaymentMethods = requiredPaymentMethods.filter(
      (paymentMethod) => ficPayments[paymentMethod] === undefined,
    );
    if (missingPaymentMethods.length > 0) {
      throw new CrmError(
        'conflict',
        `Fatture in Cloud payment mappings are incomplete: ${missingPaymentMethods.join(', ')}`,
      );
    }
  }
  const attemptId = ctx.newId();
  const attemptLockUntil = now + 5 * 60_000;
  const sessionTokenHash = keepProvidedToken ? input.tokenHash : input.fallbackTokenHash;
  const seatsUntil = seatsLimited ? holdUntil(ctx, d, intentKind === 'redirect') : null;
  if (orderId !== null) {
    const details = checkoutDetails(ctx, d, built, checked.values, people, locale);
    ctx.db.run(
      `UPDATE crm_orders SET checkout_details = ?, seats_until = ? WHERE id = ?`,
      details === null ? null : JSON.stringify(details),
      seatsUntil,
      orderId,
    );
  }

  const customerId =
    ctx.db.all<{ customer_id: string }>(
      `SELECT customer_id FROM crm_stripe_customers WHERE contact_id = ?`,
      contactId,
    )[0]?.customer_id ?? null;
  const columns = {
    contact_id: contactId,
    order_id: orderId,
    currency: catalog.currency,
    amount_minor: amount,
    selection: JSON.stringify(plan),
    field_values: JSON.stringify(checked.values),
    tracking: JSON.stringify(tracking),
    visitor_id: payload.meta.visitor_id === '' ? null : payload.meta.visitor_id,
    page_url: payload.meta.page_url === '' ? null : payload.meta.page_url,
    locale,
    payment_method: method,
    billing_country: d.settings.billing_enabled ? b.address.country : null,
    billing_customer_type: d.settings.billing_enabled
      ? (payload.billing?.customer_type ?? null)
      : null,
    billing_config_revision: ficConfig?.revision ?? null,
    billing_ad_key: input.billingPrivateData?.adKey ?? null,
    billing_protected_data: input.billingPrivateData?.ciphertext ?? null,
    payment_attempt_fingerprint: input.attemptFingerprint ?? null,
    ad_meta: JSON.stringify({
      fbp: payload.meta.fbp,
      fbc: payload.meta.fbc,
      ttp: payload.meta.ttp,
      ip: payload.meta.ip,
      user_agent: payload.meta.user_agent,
    } satisfies AdMeta),
  };
  if (existing === null) {
    ctx.db.run(
      `INSERT INTO crm_checkout_sessions (id, checkout_id, token_hash, status, contact_id, order_id, currency, amount_minor,
         selection, field_values, tracking, visitor_id, page_url, locale, payment_method, ad_meta, billing_country, billing_customer_type,
         billing_config_revision, billing_ad_key, billing_protected_data, stripe_customer_id, expires_at,
         payment_attempt_fingerprint,
         payment_attempt_lock, payment_attempt_lock_until,
         created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sessionId,
      row.id,
      sessionTokenHash,
      columns.contact_id,
      columns.order_id,
      columns.currency,
      columns.amount_minor,
      columns.selection,
      columns.field_values,
      columns.tracking,
      columns.visitor_id,
      columns.page_url,
      columns.locale,
      columns.payment_method,
      columns.ad_meta,
      columns.billing_country,
      columns.billing_customer_type,
      columns.billing_config_revision,
      columns.billing_ad_key,
      columns.billing_protected_data,
      customerId,
      now + OPEN_SESSION_TTL_MS,
      columns.payment_attempt_fingerprint,
      attemptId,
      attemptLockUntil,
      now,
      now,
    );
  } else {
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET contact_id = ?, order_id = ?, currency = ?, amount_minor = ?, selection = ?,
         field_values = ?, tracking = ?, visitor_id = ?, page_url = ?, locale = ?, payment_method = ?, ad_meta = ?,
         billing_country = ?, billing_customer_type = ?, billing_config_revision = ?, billing_ad_key = ?, billing_protected_data = ?,
         payment_attempt_fingerprint = ?, last_error = NULL,
         payment_attempt_lock = ?, payment_attempt_lock_until = ?, expires_at = ?, updated_at = ?
       WHERE id = ? AND (payment_attempt_lock_until IS NULL OR payment_attempt_lock_until <= ?)`,
      columns.contact_id,
      columns.order_id,
      columns.currency,
      columns.amount_minor,
      columns.selection,
      columns.field_values,
      columns.tracking,
      columns.visitor_id,
      columns.page_url,
      columns.locale,
      columns.payment_method,
      columns.ad_meta,
      columns.billing_country,
      columns.billing_customer_type,
      columns.billing_config_revision,
      columns.billing_ad_key,
      columns.billing_protected_data,
      columns.payment_attempt_fingerprint,
      attemptId,
      attemptLockUntil,
      now + OPEN_SESSION_TTL_MS,
      now,
      sessionId,
      now,
    );
    const claimed = ctx.db.all<
      Pick<SessionRow, 'payment_attempt_lock' | 'payment_attempt_lock_until'>
    >(
      `SELECT payment_attempt_lock, payment_attempt_lock_until FROM crm_checkout_sessions WHERE id = ?`,
      sessionId,
    )[0];
    if (
      claimed?.payment_attempt_lock !== attemptId ||
      claimed.payment_attempt_lock_until !== attemptLockUntil
    ) {
      throw new CrmError('conflict', 'another checkout attempt is already being prepared');
    }
  }
  const summaryHash = keepProvidedToken ? input.summaryHash : input.fallbackSummaryHash;
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET tenant_id = ?, summary_hash = ? WHERE id = ?`,
    input.tenantId ?? null,
    summaryHash ?? null,
    sessionId,
  );
  linkLeadSession(ctx, row.id, b.email, sessionId);
  const name = [b.given_name, b.family_name].filter((v) => v !== '').join(' ');
  const description = order === null ? row.name : `${row.name} — ${order.number}`;
  return {
    sessionId,
    reused: existing !== null,
    keepProvidedToken,
    attemptId,
    contactId,
    email: b.email,
    name,
    orderId,
    orderNumber: order?.number ?? null,
    amountMinor: amount,
    currency: catalog.currency,
    intentKind,
    save,
    methodTypes: paymentMethodTypesFor(d.payments.stripe_methods, save || intentKind === 'setup'),
    customerId: customerId ?? existing?.stripe_customer_id ?? null,
    intentId: existing?.intent_id ?? null,
    previousIntentKind: existing?.intent_kind ?? null,
    description,
    lines:
      intentKind === 'redirect' && orderId !== null
        ? checkoutLinesOf(ctx, orderId, description)
        : [],
    seatsUntil,
    quote: priced.quote,
  };
}

function sessionPlan(
  selection: Selection,
  promoCode: string,
  cart: Cart,
  priced: PricedCart,
): SessionPlan {
  const plan = cart.plan;
  const discount = priced.subscriptionDiscount;
  return {
    selection,
    promoCode,
    subscription:
      plan === null || plan.plan === null
        ? null
        : {
            planId: plan.plan.id,
            quantity: cart.planQuantity,
            unitPriceMinor: plan.unitPriceMinor,
            discount:
              discount === null
                ? null
                : {
                    promoId: discount.promo.id,
                    code: discount.promo.code,
                    kind: discount.rule.kind,
                    percentBps: discount.rule.percentBps,
                    amountMinor: discount.rule.amountMinor,
                    periodsLeft: discount.periodsLeft,
                  },
          },
  };
}

/** Draft order of the session (null when nothing is charged: a free trial alone). */
function writeDraft(
  ctx: CrmContext,
  input: {
    row: CheckoutRow;
    cart: Cart;
    priced: PricedCart;
    contactId: string;
    sessionId: string;
    existing: SessionRow | null;
    payload: { meta: { visitor_id: string } };
    promoCode: string;
    tracking: Record<string, string>;
    pricesIncludeVat: boolean;
  },
): string | null {
  const promo = input.priced.promo === null ? null : input.promoCode;
  const previous = input.existing?.order_id ?? null;
  const lines =
    input.priced.lines.length > 0
      ? input.priced.lines
      : input.cart.plan?.plan !== null && input.cart.plan?.plan !== undefined
        ? [
            {
              productId: input.cart.plan.product.id,
              planId: input.cart.plan.plan.id,
              name: input.cart.plan.name,
              sku: input.cart.plan.product.sku,
              description: null,
              quantity: input.cart.planQuantity,
              unitPriceMinor: 0,
              taxRateBps: input.cart.plan.product.tax_rate_bps,
            },
          ]
        : [];
  if (lines.length === 0) {
    if (previous !== null && getOrderRow(ctx, previous).status === 'draft')
      deleteOrder(ctx, { id: previous });
    return null;
  }
  if (previous !== null) {
    const draft = getOrderRow(ctx, previous);
    if (draft.status === 'draft') {
      return replaceDraftLines(ctx, draft, {
        lines,
        promoCode: promo,
        contactId: input.contactId,
        pricesIncludeVat: input.pricesIncludeVat,
      }).id;
    }
  }
  return createOrderRow(
    ctx,
    {
      contact_id: input.contactId,
      currency: input.priced.quote.currency,
      items: [],
      status: 'draft',
      ...(promo === null ? {} : { promo_code: promo }),
      ...(input.payload.meta.visitor_id === ''
        ? {}
        : { analytics_visitor_id: input.payload.meta.visitor_id }),
    },
    {
      source: 'checkout',
      pricesIncludeVat: input.pricesIncludeVat,
      lines,
      checkout: {
        checkoutId: input.row.id,
        sessionId: input.sessionId,
        parentOrderId: null,
        attribution: input.tracking,
      },
    },
  ).id;
}

export function attachCheckoutIntent(
  ctx: CrmContext,
  input: {
    sessionId: string;
    attemptId: string;
    contactId: string;
    /** Null for Stripe Checkout sessions (Managed Payments creates no customer here). */
    customerId: string | null;
    intentKind: SessionRow['intent_kind'];
    intentId: string | null;
  },
): { ok: true } {
  const now = ctx.now();
  const session = sessionById(ctx, input.sessionId);
  if (
    session.payment_attempt_lock !== input.attemptId ||
    session.payment_attempt_lock_until === null ||
    session.payment_attempt_lock_until <= now
  ) {
    throw new CrmError('conflict', 'checkout attempt expired before it could be attached');
  }
  if (input.customerId !== null) {
    ctx.db.run(
      `INSERT OR IGNORE INTO crm_stripe_customers (contact_id, customer_id, created_at) VALUES (?, ?, ?)`,
      input.contactId,
      input.customerId,
      now,
    );
  }
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET stripe_customer_id = ?, intent_kind = ?, intent_id = ?,
       payment_attempt_lock = NULL, payment_attempt_lock_until = NULL, updated_at = ?
     WHERE id = ? AND payment_attempt_lock = ? AND payment_attempt_lock_until > ?`,
    input.customerId,
    input.intentKind,
    input.intentId,
    now,
    input.sessionId,
    input.attemptId,
    now,
  );
  const attached = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_checkout_sessions
     WHERE id = ? AND stripe_customer_id IS ? AND intent_kind IS ? AND intent_id IS ?
       AND payment_attempt_lock IS NULL AND payment_attempt_lock_until IS NULL`,
    input.sessionId,
    input.customerId,
    input.intentKind,
    input.intentId,
  )[0];
  if (attached === undefined) {
    throw new CrmError('conflict', 'checkout attempt expired before it could be attached');
  }
  return { ok: true };
}

export function releaseCheckoutIntentLock(
  ctx: CrmContext,
  input: { sessionId: string; attemptId: string },
): { ok: true } {
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET payment_attempt_lock = NULL, payment_attempt_lock_until = NULL,
       updated_at = ? WHERE id = ? AND payment_attempt_lock = ?`,
    ctx.now(),
    input.sessionId,
    input.attemptId,
  );
  return { ok: true };
}

// ----------------------------------------------------------------- settlement

export interface IntentFacts {
  /** PaymentIntent, SetupIntent or (`checkout`) Stripe Checkout Session id. */
  intentId: string;
  kind: 'payment' | 'setup' | 'checkout';
  status: string;
  amountReceived: number;
  customerId: string | null;
  paymentMethodId: string | null;
  /** The method and collection date read from Stripe's successful Charge. */
  paymentMethod?: 'card' | 'paypal' | 'direct_debit' | 'other';
  paidAt?: string;
  failureMessage: string | null;
  /** PaymentIntent of a paid Checkout Session (refunds go through it). */
  paymentIntentId?: string | null;
}

/**
 * Purchases without a saved card (bank transfer, Stripe Checkout): offers
 * are accepted without one click, and subscription offers are skipped.
 */
export function withoutSavedCard(
  session: Pick<SessionRow, 'payment_method' | 'intent_kind'>,
): boolean {
  return session.payment_method === 'bank_transfer' || session.intent_kind === 'checkout';
}

/**
 * First offer still to show, skipping the ones already answered. With
 * `skipPlans`, subscription offers are passed over along their decline branch.
 */
export function nextOfferKey(
  d: CheckoutDefinition,
  from: string,
  seen: readonly OfferRecord[],
  skipPlans = false,
): string | null {
  const done = new Set(seen.map((o) => o.key));
  const visited = new Set<string>();
  let key = from;
  while (key !== '' && !done.has(key) && !visited.has(key)) {
    visited.add(key);
    const offer = d.offers.find((o) => o.key === key);
    if (offer === undefined) return null;
    if (!skipPlans || offer.item_kind !== 'plan') return key;
    key = offer.on_decline;
  }
  return null;
}

export function nextStepOf(
  d: CheckoutDefinition,
  row: Pick<SessionRow, 'current_offer'>,
): NextStep {
  if (row.current_offer !== null) {
    const offer = d.offers.find((o) => o.key === row.current_offer);
    if (offer !== undefined)
      return { kind: 'offer', url: offer.page_url === '' ? null : offer.page_url };
  }
  return {
    kind: 'thank_you',
    url: d.settings.thank_you_url === '' ? null : d.settings.thank_you_url,
    details: d.settings.thank_you_details,
  };
}

/**
 * Settles the purchase. A bank transfer one is placed unpaid: tags and the
 * paid mark wait for the transfer (`onCheckoutOrderPaid`). A Stripe Checkout
 * one records the whole order total (Stripe's amount also holds the taxes it
 * added).
 */
function settleRow(ctx: CrmContext, session: SessionRow, facts: IntentFacts): void {
  const row = getCheckoutRow(ctx, session.checkout_id);
  const d = storedCheckoutDefinition(row);
  const now = ctx.now();
  const plan = sessionPlanOf(session);
  const bank = session.payment_method === 'bank_transfer';
  const billingProfile = ficBillingProfileOf(session);
  const billingConfig =
    billingProfile === null ? null : fattureInCloudConfigAtRevision(ctx, billingProfile.revision);
  const billingTaxRateBps =
    billingConfig === null || billingProfile === null
      ? undefined
      : checkoutVatRateBps(billingConfig, {
          country: billingProfile.country,
          customerType: billingProfile.customerType,
        });
  if (session.order_id !== null) {
    const draft = getOrderRow(ctx, session.order_id);
    saveCheckoutOrderBillingProfile(ctx, { orderId: draft.id, profile: billingProfile });
    if (draft.status === 'draft') {
      ctx.db.run(
        `UPDATE crm_orders SET payment_method = ? WHERE id = ?`,
        session.payment_method,
        draft.id,
      );
    }
    const order = finalizeDraftRow(ctx, getOrderRow(ctx, draft.id));
    if (bank) keepSeatsForTransfer(ctx, d, order.id);
    else setSeatsUntil(ctx, order.id, null);
    const amount =
      facts.kind === 'setup'
        ? 0
        : facts.kind === 'checkout'
          ? order.total_minor - order.paid_minor
          : facts.amountReceived;
    if (!bank && amount > 0) {
      recordPayment(
        ctx,
        {
          orderId: order.id,
          data: {
            amount_minor: amount,
            method: facts.paymentMethod ?? 'card',
            status: 'succeeded',
            transaction_id: facts.paymentIntentId ?? facts.intentId,
            ...(facts.paidAt === undefined ? {} : { paid_at: facts.paidAt }),
          },
        },
        { allowProviderOverpayment: true },
      );
    }
  }
  if (session.contact_id !== null && !bank) tagBuyer(ctx, session.contact_id, d.crm.tag_ids);
  convertLead(ctx, session.id);
  const paymentMethod = facts.paymentMethodId ?? session.stripe_payment_method_id;
  const customer = facts.customerId ?? session.stripe_customer_id;
  if (plan.subscription !== null && session.contact_id !== null) {
    const s = plan.subscription;
    startCheckoutSubscription(ctx, {
      contactId: session.contact_id,
      planId: s.planId,
      quantity: s.quantity,
      unitPriceMinor: s.unitPriceMinor,
      firstOrderId: session.order_id,
      discount:
        s.discount === null
          ? null
          : {
              promoId: s.discount.promoId,
              code: s.discount.code,
              rule: {
                kind: s.discount.kind,
                percentBps: s.discount.percentBps,
                amountMinor: s.discount.amountMinor,
              },
              periodsLeft: s.discount.periodsLeft,
            },
      stripeCustomerId: customer,
      stripePaymentMethodId: paymentMethod,
      visitorId: session.visitor_id,
      fattureInCloudBillingProfile: billingProfile,
      pricesIncludeVat: billingProfile !== null,
      taxRateBps: billingTaxRateBps,
    });
  }
  const noCard = withoutSavedCard(session);
  const firstOffer =
    paymentMethod === null && !noCard ? null : nextOfferKey(d, d.settings.first_offer, [], noCard);
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET status = ?, paid_at = ?, completed_at = ?, stripe_payment_method_id = ?,
       stripe_customer_id = ?, current_offer = ?, last_error = NULL, payment_attempt_lock = NULL,
       payment_attempt_lock_until = NULL, expires_at = ?, updated_at = ? WHERE id = ?`,
    firstOffer === null ? 'completed' : 'paid',
    bank ? null : now,
    firstOffer === null ? now : null,
    paymentMethod,
    customer,
    firstOffer,
    now + d.settings.offer_window_minutes * 60_000,
    now,
    session.id,
  );
  if (!bank) scheduleConfirmation(ctx, session.id, firstOffer === null ? 'now' : 'idle');
}

/**
 * Records the outcome of the checkout intent; idempotent (the browser and
 * the webhook both report it, in any order).
 */
export function settleCheckoutIntent(
  ctx: CrmContext,
  input: IntentFacts,
): { sessionId: string | null } {
  const session = ctx.db.all<SessionRow>(
    `SELECT * FROM crm_checkout_sessions WHERE intent_id = ?`,
    input.intentId,
  )[0];
  if (session === undefined) return { sessionId: null };
  if (session.status === 'expired' && input.status === 'succeeded') {
    // Paid in a tab left open after the cleanup: the purchase still goes through.
    if (session.order_id !== null) restoreDraft(ctx, session.order_id);
    settleRow(ctx, session, input);
    return { sessionId: session.id };
  }
  if (session.status !== 'open' && session.status !== 'processing')
    return { sessionId: session.id };
  const now = ctx.now();
  if (input.status === 'succeeded') {
    settleRow(ctx, session, input);
  } else if (input.status === 'processing') {
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET status = 'processing', updated_at = ? WHERE id = ?`,
      now,
      session.id,
    );
  } else if (input.failureMessage !== null) {
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET status = 'open', last_error = ?, updated_at = ? WHERE id = ?`,
      input.failureMessage.slice(0, 500),
      now,
      session.id,
    );
  }
  return { sessionId: session.id };
}

/**
 * Abandoned purchases (run by the TenantDb alarm): open sessions past their
 * expiry are marked `expired` and their draft orders deleted; expired ones
 * are deleted once the retention for late payments is over.
 */
export function expireCheckoutSessions(
  ctx: CrmContext,
  input: { limit?: number } = {},
): { expired: number; deleted: number } {
  const now = ctx.now();
  const limit = input.limit ?? 200;
  const stale = ctx.db.all<{ id: string; order_id: string | null }>(
    `SELECT id, order_id FROM crm_checkout_sessions WHERE status = 'open' AND expires_at <= ? ORDER BY expires_at LIMIT ?`,
    now - SESSION_CLEANUP_MS,
    limit,
  );
  for (const s of stale) {
    if (s.order_id !== null) {
      const draft = ctx.db.all(
        `SELECT 1 FROM crm_orders WHERE id = ? AND status = 'draft' AND deleted_at IS NULL`,
        s.order_id,
      );
      if (draft.length > 0) deleteOrder(ctx, { id: s.order_id });
    }
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET status = 'expired', updated_at = ? WHERE id = ?`,
      now,
      s.id,
    );
  }
  const old = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_checkout_sessions WHERE status = 'expired' AND expires_at <= ? LIMIT ?`,
    now - EXPIRED_SESSION_RETENTION_MS,
    limit,
  );
  for (const s of old) ctx.db.run(`DELETE FROM crm_checkout_sessions WHERE id = ?`, s.id);
  purgeTests(ctx);
  return { expired: stale.length, deleted: old.length };
}

/** When the next abandoned session becomes due for `expireCheckoutSessions`. */
export function nextSessionCleanup(db: CrmContext['db']): number | null {
  const row = db.all<{ open: number | null; expired: number | null }>(
    `SELECT MIN(CASE WHEN status = 'open' THEN expires_at END) AS open,
       MIN(CASE WHEN status = 'expired' THEN expires_at END) AS expired
     FROM crm_checkout_sessions WHERE status IN ('open', 'expired')`,
  )[0];
  const open = row?.open ?? null;
  const expired = row?.expired ?? null;
  const due = [
    nextTestPurge(db),
    open === null ? null : open + SESSION_CLEANUP_MS,
    expired === null ? null : expired + EXPIRED_SESSION_RETENTION_MS,
  ].filter((t): t is number => t !== null);
  return due.length === 0 ? null : Math.min(...due);
}

/** A purchase with nothing to pay and nothing to save (100% discount on one-time items). */
export function settleFreeSession(
  ctx: CrmContext,
  input: {
    sessionId: string;
    attemptId: string;
    contactId: string;
    customerId: string | null;
  },
): { ok: true } {
  const session = sessionById(ctx, input.sessionId);
  if (session.status !== 'open') return { ok: true };
  if (
    session.payment_attempt_lock !== input.attemptId ||
    session.payment_attempt_lock_until === null ||
    session.payment_attempt_lock_until <= ctx.now()
  ) {
    throw new CrmError('conflict', 'checkout attempt expired before free settlement');
  }
  if (session.contact_id !== input.contactId || session.amount_minor !== 0) {
    throw new CrmError('conflict', 'checkout changed before free settlement');
  }
  if (session.order_id !== null) {
    const order = getOrderRow(ctx, session.order_id);
    if (order.status !== 'draft' || order.total_minor !== 0) {
      throw new CrmError('conflict', 'checkout order changed before free settlement');
    }
  }
  if (input.customerId !== null) {
    ctx.db.run(
      `INSERT OR IGNORE INTO crm_stripe_customers (contact_id, customer_id, created_at)
       VALUES (?, ?, ?)`,
      input.contactId,
      input.customerId,
      ctx.now(),
    );
  }
  settleRow(ctx, session, {
    intentId: '',
    kind: 'setup',
    status: 'succeeded',
    amountReceived: 0,
    customerId: input.customerId,
    paymentMethodId: null,
    failureMessage: null,
  });
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET intent_kind = NULL, intent_id = NULL, updated_at = ? WHERE id = ?`,
    ctx.now(),
    session.id,
  );
  return { ok: true };
}

/**
 * Places a bank transfer purchase: the order is finalized unpaid with the
 * coordinates of the checkout bank account, then the offer chain (if any)
 * starts. The summary email goes out at the end of the chain.
 */
export function settleBankTransfer(
  ctx: CrmContext,
  input: { sessionId: string; attemptId: string; tenantId: string },
): { ok: true } {
  const session = sessionById(ctx, input.sessionId);
  if (
    session.payment_attempt_lock !== input.attemptId ||
    session.payment_attempt_lock_until === null ||
    session.payment_attempt_lock_until <= ctx.now()
  ) {
    throw new CrmError('conflict', 'checkout attempt expired before bank transfer was prepared');
  }
  if (session.status !== 'open' || session.payment_method !== 'bank_transfer') {
    throw new CrmError('conflict', 'checkout session is no longer open for bank transfer');
  }
  const d = storedCheckoutDefinition(getCheckoutRow(ctx, session.checkout_id));
  const account = bankAccountById(ctx, d.payments.bank_transfer.account_id);
  if (account === null)
    throw new CrmError('conflict', 'bank transfer is not available for this checkout');
  const details = JSON.stringify(bankSnapshot(account, input.tenantId));
  ctx.db.run(`UPDATE crm_checkout_sessions SET bank_details = ? WHERE id = ?`, details, session.id);
  settleRow(
    ctx,
    { ...session, bank_details: details },
    {
      intentId: '',
      kind: 'setup',
      status: 'succeeded',
      amountReceived: 0,
      customerId: null,
      paymentMethodId: null,
      failureMessage: null,
    },
  );
  const settled = sessionById(ctx, session.id);
  scheduleSummary(ctx, session.id, settled.current_offer === null ? 'now' : 'idle', false);
  return { ok: true };
}

export function checkoutCompletion(
  ctx: CrmContext,
  input: { tokenHash: string },
): CompleteResult & {
  intentId: string | null;
  intentKind: SessionRow['intent_kind'];
  attemptFingerprint: string | null;
} {
  const session = sessionByToken(ctx, input.tokenHash);
  const d = storedCheckoutDefinition(getCheckoutRow(ctx, session.checkout_id));
  const locale = resolveLocale(session.locale);
  const success =
    d.settings.success_message !== ''
      ? d.settings.success_message
      : CHECKOUT_STRINGS[locale].success;
  const orderNumber = session.order_id === null ? null : getOrderRow(ctx, session.order_id).number;
  const base = {
    intentId: session.intent_id,
    intentKind: session.intent_kind,
    attemptFingerprint: session.payment_attempt_fingerprint,
    order_number: orderNumber,
    success_message: success,
    bank_transfer: null,
    summary: d.settings.thank_you_details ? completionSummary(ctx, session) : null,
  };
  if (
    (session.status === 'paid' || session.status === 'completed') &&
    session.payment_method === 'bank_transfer'
  ) {
    return {
      ...base,
      status: 'pending',
      message: null,
      next: nextStepOf(d, session),
      bank_transfer: bankTransferDetails(ctx, session),
    };
  }
  if (session.status === 'paid' || session.status === 'completed') {
    return { ...base, status: 'paid', message: null, next: nextStepOf(d, session) };
  }
  if (session.status === 'processing') {
    return {
      ...base,
      status: 'processing',
      message: null,
      next: nextStepOf(d, { current_offer: null }),
    };
  }
  return { ...base, status: 'failed', message: session.last_error, next: null, summary: null };
}
