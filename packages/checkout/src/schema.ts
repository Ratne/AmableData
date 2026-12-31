import { formFieldSchema, formStyleSchema, FORM_LOCALES, UPDATE_POLICIES } from '@amable/forms';
import { z } from 'zod';
import { STRIPE_METHOD_MODES, STRIPE_PAYMENT_METHOD_TYPES } from './payment-methods';
import { quantityAllowed, quantityRulesOf } from './rules';

/**
 * Checkout definition: the JSON document edited in the commerce section,
 * stored on the checkout row. Items and offers point at catalog products or
 * subscription plans; prices come from the catalog unless overridden here.
 *
 * Purchase flow: the buyer pays the selected items (+ order bumps) on the
 * checkout, then walks the post-purchase offer chain (one-click upsells and
 * downsells charged on the saved payment method) and lands on the thank-you
 * page.
 */

export const OFFER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const id = z.string().min(1).max(64);
const httpUrl = z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).default('');
const cssValue = (fallback: string) =>
  z
    .string()
    .trim()
    .max(200)
    .regex(/^[^{}<>;\\]*$/, 'invalid CSS value')
    .default(fallback);
const priceOverride = z.number().int().min(0).max(100_000_000_00).nullable().default(null);

export const ITEM_KINDS = ['product', 'plan'] as const;
export type CheckoutItemKind = (typeof ITEM_KINDS)[number];

const LOCAL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
/** Wall-clock time (`2027-03-20T10:00`) in the time zone of the checkout sales. */
const localTime = z
  .string()
  .regex(LOCAL_TIME_RE, 'expected YYYY-MM-DDTHH:MM')
  .refine((v) => {
    const at = Date.parse(`${v}:00Z`);
    return !Number.isNaN(at) && new Date(at).toISOString().startsWith(v);
  }, 'invalid date')
  .nullable()
  .default(null);
const salesMessage = z.string().max(500).default('');

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value !== '';
  } catch {
    return false;
  }
}

/** Price of every unit from `from_quantity` on (e.g. the second person pays less). */
export const priceTierSchema = z.object({
  from_quantity: z.number().int().min(2).max(999),
  price_minor: z.number().int().min(0).max(100_000_000_00),
});
export type PriceTier = z.infer<typeof priceTierSchema>;

export const checkoutItemSchema = z.object({
  id,
  kind: z.enum(ITEM_KINDS),
  /** Product id (`product`) or subscription plan id (`plan`). */
  ref_id: id,
  quantity: z.number().int().min(1).max(999).default(1),
  /** Price for this checkout (minor units); null = catalog price. Plans: price per period. */
  price_minor: priceOverride,
  /** Empty: catalog name. */
  label: z.string().max(200).default(''),
  description: z.string().max(1000).default(''),
  image_url: httpUrl,
  /** `item_selection: one`: the item selected when the page opens; `any`: checked when the page opens. */
  preselected: z.boolean().default(false),
  /** Quantities the buyer can pick (`allow_quantity`): min, min + step… up to max (null: 999). */
  min_quantity: z.number().int().min(1).max(999).default(1),
  max_quantity: z.number().int().min(1).max(999).nullable().default(null),
  quantity_step: z.number().int().min(1).max(999).default(1),
  /** Products only. */
  price_tiers: z.array(priceTierSchema).max(10).default([]),
  /** On sale from / until, in `settings.sales.timezone`; null: as the checkout. */
  opens_at: localTime,
  closes_at: localTime,
  before_message: salesMessage,
  after_message: salesMessage,
});
export type CheckoutItem = z.infer<typeof checkoutItemSchema>;

export const BUMP_SKINS = ['classic', 'highlight', 'dashed', 'minimal', 'ribbon'] as const;
export type BumpSkin = (typeof BUMP_SKINS)[number];
export const BUMP_POSITIONS = ['below_items', 'above_payment', 'below_payment'] as const;

/** Order bump: one-checkbox add-on offered on the checkout itself (products only). */
export const bumpSchema = z.object({
  id,
  product_id: id,
  quantity: z.number().int().min(1).max(999).default(1),
  price_minor: priceOverride,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(''),
  image_url: httpUrl,
  skin: z.enum(BUMP_SKINS).default('classic'),
  position: z.enum(BUMP_POSITIONS).default('above_payment'),
  /** Box accent; empty: the checkout primary color. */
  color: cssValue(''),
  checked: z.boolean().default(false),
});
export type Bump = z.infer<typeof bumpSchema>;

export const OFFER_KINDS = ['upsell', 'downsell'] as const;

/**
 * Post-purchase offer. Accepting charges the saved payment method at once
 * (one click); `on_accept` / `on_decline` name the next offer (empty: the
 * thank-you page).
 */
export const offerSchema = z.object({
  key: z.string().regex(OFFER_KEY_RE, 'lowercase letters, digits, - and _'),
  kind: z.enum(OFFER_KINDS).default('upsell'),
  item_kind: z.enum(ITEM_KINDS).default('product'),
  ref_id: id,
  quantity: z.number().int().min(1).max(999).default(1),
  price_minor: priceOverride,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(''),
  image_url: httpUrl,
  /** Landing page holding the offer block; empty: the hosted offer page. */
  page_url: httpUrl,
  on_accept: z.union([z.literal(''), z.string().regex(OFFER_KEY_RE)]).default(''),
  on_decline: z.union([z.literal(''), z.string().regex(OFFER_KEY_RE)]).default(''),
});
export type Offer = z.infer<typeof offerSchema>;

export const CONTACT_FIELD_MODES = ['hidden', 'optional', 'required'] as const;
export type ContactFieldMode = (typeof CONTACT_FIELD_MODES)[number];
export const ADDRESS_LINE2_MODES = ['hidden', 'optional'] as const;

/** Buyer fields always present (email is always required: receipts, contact matching). */
export const checkoutContactSchema = z.object({
  name: z.enum(CONTACT_FIELD_MODES).default('required'),
  phone: z.enum(CONTACT_FIELD_MODES).default('optional'),
  company: z.enum(CONTACT_FIELD_MODES).default('hidden'),
  address: z.enum(CONTACT_FIELD_MODES).default('hidden'),
  /** Apartment, suite: shown with the address, never required. */
  address_line2: z.enum(ADDRESS_LINE2_MODES).default('optional'),
  /** Suggestions while typing the street (the CRM address lookup). */
  address_autocomplete: z.boolean().default(true),
  default_country: z
    .string()
    .regex(/^([A-Z]{2})?$/)
    .default('IT'),
});
export type CheckoutContact = z.infer<typeof checkoutContactSchema>;

export const ITEM_SELECTIONS = ['all', 'one', 'any'] as const;
export type ItemSelection = (typeof ITEM_SELECTIONS)[number];

export const AUTO_DISCOUNT_SCOPES = ['matching', 'order'] as const;
export type AutoDiscountScope = (typeof AUTO_DISCOUNT_SCOPES)[number];

/**
 * Automatic discount: applies when the cart holds every listed item with at
 * least its quantity. `matching` discounts the listed items, `order` every
 * product line (items and bumps). Subscription plans are never discounted
 * (renewals would not keep it). When several rules match, the largest wins.
 */
export const autoDiscountSchema = z.object({
  id,
  /** Shown in the order summary. */
  label: z.string().trim().min(1).max(100),
  conditions: z
    .array(
      z.object({
        item_id: id,
        min_quantity: z.number().int().min(1).max(999).default(1),
      }),
    )
    .min(1)
    .max(10),
  kind: z.enum(['percent', 'fixed']).default('percent'),
  percent_bps: z.number().int().min(1).max(10_000).nullable().default(null),
  /** Checkout currency. */
  amount_minor: z.number().int().min(1).max(100_000_000_00).nullable().default(null),
  scope: z.enum(AUTO_DISCOUNT_SCOPES).default('matching'),
});
export type AutoDiscount = z.infer<typeof autoDiscountSchema>;

/** When the checkout sells, with the messages shown outside the window (empty: the standard ones). */
export const checkoutSalesSchema = z.object({
  timezone: z.string().max(64).refine(isTimeZone, 'unknown time zone').default('Europe/Rome'),
  opens_at: localTime,
  closes_at: localTime,
  before_message: salesMessage,
  after_message: salesMessage,
  sold_out_message: salesMessage,
});
export type CheckoutSales = z.infer<typeof checkoutSalesSchema>;

export const SEATS_SHOW = ['always', 'low', 'never'] as const;
export const SEATS_PARTIAL_REFUND = ['manual', 'proportional'] as const;

/** Seats of the products with a capacity (`capacity` of the product). */
export const checkoutSeatsSchema = z.object({
  /** Number of seats left: always, only from `low_threshold` down, or never. */
  show: z.enum(SEATS_SHOW).default('always'),
  low_threshold: z.number().int().min(1).max(999).default(10),
  /** Seats stay reserved this long while the buyer pays. */
  hold_minutes: z.number().int().min(10).max(120).default(30),
  /** Partial refund: seats freed by hand on the order, or as many as the amount pays for. */
  partial_refund: z.enum(SEATS_PARTIAL_REFUND).default('manual'),
  /** Bank transfer: seats freed after these days without the transfer; null: when the order is cancelled. */
  bank_transfer_days: z.number().int().min(1).max(60).nullable().default(null),
});
export type CheckoutSeats = z.infer<typeof checkoutSeatsSchema>;

export const checkoutSettingsSchema = z.object({
  /** `all`: every item is bought; `one`: the buyer picks one (e.g. plans); `any`: the buyer checks the items to buy. */
  item_selection: z.enum(ITEM_SELECTIONS).default('all'),
  allow_quantity: z.boolean().default(false),
  promo_codes: z.boolean().default(true),
  /** Every positive payment on this checkout is handled by the billing app. */
  billing_enabled: z.boolean().default(false),
  /** A valid promo code adds to the automatic discounts; off: the promo code replaces them. */
  discounts_stack_promo: z.boolean().default(false),
  /** Query parameter that applies a promo code on load (empty: disabled). */
  promo_param: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{0,64}$/)
    .default('promo'),
  first_offer: z.union([z.literal(''), z.string().regex(OFFER_KEY_RE)]).default(''),
  /** Where the buyer lands at the end; empty: the built-in confirmation. */
  thank_you_url: httpUrl,
  success_message: z.string().max(2000).default(''),
  button_label: z.string().max(100).default(''),
  /** Two steps: contact details first, then bumps and payment (the lead is sent on "Continue"). */
  two_step: z.boolean().default(false),
  continue_label: z.string().max(100).default(''),
  heading: z.string().max(200).default(''),
  terms_url: httpUrl,
  terms_label: z.string().max(300).default(''),
  locale: z.enum(FORM_LOCALES).default('auto'),
  /** Hostnames allowed to embed the checkout (empty: any). Subdomains match. */
  allowed_domains: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9.-]{1,253}$/),
    )
    .max(50)
    .default([]),
  hosted_enabled: z.boolean().default(true),
  /** Minutes the post-purchase offers stay chargeable after the payment. */
  offer_window_minutes: z
    .number()
    .int()
    .min(5)
    .max(24 * 60)
    .default(60),
  /**
   * Abandoned cart: the email is saved as soon as the buyer types it; with
   * no purchase within `delay_minutes` the contact is created (or updated)
   * and gets `checkout.abandoned` (automation trigger "Cart abandoned").
   */
  abandoned_cart: z
    .object({
      enabled: z.boolean().default(false),
      delay_minutes: z
        .number()
        .int()
        .min(15)
        .max(7 * 24 * 60)
        .default(60),
    })
    .default({ enabled: false, delay_minutes: 60 }),
  sales: checkoutSalesSchema.default(() => checkoutSalesSchema.parse({})),
  seats: checkoutSeatsSchema.default(() => checkoutSeatsSchema.parse({})),
  /** Email with the purchase details, sent once paid (after the post-purchase offers). */
  confirmation_email: z
    .object({
      enabled: z.boolean().default(false),
      /** Empty: the standard subject and introduction. */
      subject: z.string().max(200).default(''),
      intro: z.string().max(2000).default(''),
    })
    .default({ enabled: false, subject: '', intro: '' }),
  /** Purchase details on the built-in confirmation and, with the summary block, on the thank-you page. */
  thank_you_details: z.boolean().default(false),
});
export type CheckoutSettings = z.infer<typeof checkoutSettingsSchema>;

export const checkoutStyleSchema = formStyleSchema.extend({
  layout: z.enum(['one_column', 'two_columns']).default('two_columns'),
  summary_background: cssValue('#f9fafb'),
});
export type CheckoutStyle = z.infer<typeof checkoutStyleSchema>;

export const checkoutCrmSchema = z.object({
  tag_ids: z.array(z.string().min(1).max(64)).max(50).default([]),
  lead_source_id: z.string().min(1).max(64).nullable().default(null),
  owner_id: z.string().min(1).max(64).nullable().default(null),
  update_policy: z.enum(UPDATE_POLICIES).default('fill_empty'),
});

export const CHECKOUT_PAYMENT_METHODS = ['card', 'bank_transfer'] as const;
export type CheckoutPaymentMethod = (typeof CHECKOUT_PAYMENT_METHODS)[number];

/**
 * Payment methods the buyer may choose. `card`: the workspace Stripe account.
 * `bank_transfer`: the order is placed unpaid and the buyer gets the
 * coordinates of `account_id` (a workspace bank account); one-time purchases
 * only, since renewals need a saved card.
 */
/**
 * Stripe methods of the in-page payment (Payment Element). With Stripe
 * Managed Payments the card goes through Stripe Checkout, which picks them.
 */
export const stripeMethodsSchema = z.object({
  mode: z.enum(STRIPE_METHOD_MODES).default('automatic'),
  types: z
    .array(z.enum(STRIPE_PAYMENT_METHOD_TYPES))
    .max(STRIPE_PAYMENT_METHOD_TYPES.length)
    .default(['card']),
  wallets: z.boolean().default(true),
});
export type StripeMethods = z.infer<typeof stripeMethodsSchema>;

export const checkoutPaymentsSchema = z.object({
  card: z.boolean().default(true),
  stripe_methods: stripeMethodsSchema.default(() => stripeMethodsSchema.parse({})),
  bank_transfer: z
    .object({
      enabled: z.boolean().default(false),
      account_id: z.string().max(64).default(''),
    })
    .default({ enabled: false, account_id: '' }),
});
export type CheckoutPayments = z.infer<typeof checkoutPaymentsSchema>;

/** Field keys of the built-in buyer fields: custom fields cannot reuse them. */
export const RESERVED_FIELD_KEYS = [
  'email',
  'given_name',
  'family_name',
  'phone',
  'company_name',
  'address_line1',
  'address_line2',
  'address_city',
  'address_postal_code',
  'address_region',
  'address_country',
] as const;

const noFiles = { message: 'checkouts take no file uploads', path: ['kind'] };

/** Extra field of the checkout: `show_for` adds the option and the quantity to `visible_if`. */
export const checkoutFieldSchema = formFieldSchema.extend({
  show_for: z
    .object({
      /** Shown when one of these items is in the cart; empty: any item. */
      items: z.array(id).max(20).default([]),
      /** Bounds on the quantity of those items together. */
      min_quantity: z.number().int().min(1).max(999).nullable().default(null),
      max_quantity: z.number().int().min(1).max(999).nullable().default(null),
    })
    .nullable()
    .default(null),
});
export type CheckoutField = z.infer<typeof checkoutFieldSchema>;

/** Fields asked once per person: as many times as the quantity of the listed items. */
export const checkoutParticipantsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Title of the section; empty: the standard one. */
  title: z.string().max(200).default(''),
  fields: z
    .array(formFieldSchema.refine((field) => field.kind !== 'file', noFiles))
    .max(20)
    .default([]),
  /** Items that ask for participants; empty: every item. */
  items: z.array(id).max(20).default([]),
});
export type CheckoutParticipants = z.infer<typeof checkoutParticipantsSchema>;

export const checkoutDefinitionSchema = z
  .object({
    items: z.array(checkoutItemSchema).max(20).default([]),
    bumps: z.array(bumpSchema).max(5).default([]),
    offers: z.array(offerSchema).max(10).default([]),
    discounts: z.array(autoDiscountSchema).max(10).default([]),
    /** Extra fields (same builder as forms, without file uploads); `prefill_param` reads them from the URL. */
    fields: z
      .array(checkoutFieldSchema.refine((field) => field.kind !== 'file', noFiles))
      .max(50)
      .default([]),
    participants: checkoutParticipantsSchema.default(() => checkoutParticipantsSchema.parse({})),
    contact: checkoutContactSchema.default(() => checkoutContactSchema.parse({})),
    settings: checkoutSettingsSchema.default(() => checkoutSettingsSchema.parse({})),
    style: checkoutStyleSchema.default(() => checkoutStyleSchema.parse({})),
    crm: checkoutCrmSchema.default(() => checkoutCrmSchema.parse({})),
    payments: checkoutPaymentsSchema.default(() => checkoutPaymentsSchema.parse({})),
  })
  .superRefine((d, ctx) => {
    const unique = (
      values: string[],
      path: (i: number) => (string | number)[],
      message: string,
    ): void => {
      const seen = new Set<string>();
      values.forEach((v, i) => {
        if (seen.has(v)) ctx.addIssue({ code: 'custom', path: path(i), message });
        seen.add(v);
      });
    };
    unique(
      d.items.map((i) => i.id),
      (i) => ['items', i, 'id'],
      'duplicate item id',
    );
    unique(
      d.bumps.map((b) => b.id),
      (i) => ['bumps', i, 'id'],
      'duplicate bump id',
    );
    unique(
      d.offers.map((o) => o.key),
      (i) => ['offers', i, 'key'],
      'duplicate offer key',
    );
    unique(
      d.fields.map((f) => f.key),
      (i) => ['fields', i, 'key'],
      'duplicate field key',
    );
    const reserved = new Set<string>(RESERVED_FIELD_KEYS);
    d.fields.forEach((f, i) => {
      if (reserved.has(f.key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['fields', i, 'key'],
          message: 'reserved for the buyer fields',
        });
      }
    });
    unique(
      d.participants.fields.map((f) => f.key),
      (i) => ['participants', 'fields', i, 'key'],
      'duplicate field key',
    );
    const itemIds = new Set(d.items.map((i) => i.id));
    const knownItems = (ids: string[], path: (string | number)[]): void => {
      ids.forEach((itemId, i) => {
        if (!itemIds.has(itemId))
          ctx.addIssue({ code: 'custom', path: [...path, i], message: 'pick an item of this checkout' });
      });
    };
    d.fields.forEach((f, i) => {
      if (f.show_for === null) return;
      knownItems(f.show_for.items, ['fields', i, 'show_for', 'items']);
      const { min_quantity: min, max_quantity: max } = f.show_for;
      if (min !== null && max !== null && max < min) {
        ctx.addIssue({
          code: 'custom',
          path: ['fields', i, 'show_for', 'max_quantity'],
          message: 'must not be lower than the minimum',
        });
      }
    });
    knownItems(d.participants.items, ['participants', 'items']);
    const checkWindow = (
      value: { opens_at: string | null; closes_at: string | null },
      path: (string | number)[],
    ): void => {
      if (value.opens_at !== null && value.closes_at !== null && value.closes_at <= value.opens_at) {
        ctx.addIssue({ code: 'custom', path: [...path, 'closes_at'], message: 'must be after the opening' });
      }
    };
    checkWindow(d.settings.sales, ['settings', 'sales']);
    d.items.forEach((item, i) => {
      checkWindow(item, ['items', i]);
      if (item.kind === 'plan' && item.price_tiers.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'price_tiers'],
          message: 'subscription plans have one price',
        });
      }
      unique(
        item.price_tiers.map((tier) => String(tier.from_quantity)),
        (j) => ['items', i, 'price_tiers', j, 'from_quantity'],
        'duplicate quantity',
      );
      if (item.max_quantity !== null && item.max_quantity < item.min_quantity) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'max_quantity'],
          message: 'must not be lower than the minimum',
        });
      } else if (
        d.settings.allow_quantity &&
        !quantityAllowed(quantityRulesOf(item, d.participants), item.quantity)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'quantity'],
          message: 'not one of the quantities the buyer can pick',
        });
      }
    });
    unique(
      d.discounts.map((r) => r.id),
      (i) => ['discounts', i, 'id'],
      'duplicate discount id',
    );
    const products = new Set(d.items.filter((i) => i.kind === 'product').map((i) => i.id));
    d.discounts.forEach((rule, i) => {
      rule.conditions.forEach((c, j) => {
        if (!products.has(c.item_id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['discounts', i, 'conditions', j, 'item_id'],
            message: 'pick a product of this checkout',
          });
        }
      });
      unique(
        rule.conditions.map((c) => c.item_id),
        (j) => ['discounts', i, 'conditions', j, 'item_id'],
        'duplicate condition item',
      );
      if (rule.kind === 'percent' && rule.percent_bps === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['discounts', i, 'percent_bps'],
          message: 'set the percentage',
        });
      }
      if (rule.kind === 'fixed' && rule.amount_minor === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['discounts', i, 'amount_minor'],
          message: 'set the amount',
        });
      }
    });
    if (
      d.settings.item_selection !== 'one' &&
      d.items.filter((i) => i.kind === 'plan').length > 1
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: 'only one subscription plan can be bought at a time (use "pick one")',
      });
    }
    if (!d.payments.card && !d.payments.bank_transfer.enabled) {
      ctx.addIssue({
        code: 'custom',
        path: ['payments', 'card'],
        message: 'enable at least one payment method',
      });
    }
    if (d.payments.bank_transfer.enabled && d.payments.bank_transfer.account_id === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['payments', 'bank_transfer', 'account_id'],
        message: 'pick the bank account',
      });
    }
    if (!d.payments.card && d.items.some((i) => i.kind === 'plan')) {
      ctx.addIssue({
        code: 'custom',
        path: ['payments', 'card'],
        message:
          'subscription plans need the card payment (renewals are charged on the saved card)',
      });
    }
    const keys = new Set(d.offers.map((o) => o.key));
    const known = (key: string): boolean => key === '' || keys.has(key);
    if (!known(d.settings.first_offer)) {
      ctx.addIssue({ code: 'custom', path: ['settings', 'first_offer'], message: 'unknown offer' });
    }
    d.offers.forEach((o, i) => {
      if (!known(o.on_accept) || o.on_accept === o.key) {
        ctx.addIssue({
          code: 'custom',
          path: ['offers', i, 'on_accept'],
          message: 'unknown offer',
        });
      }
      if (!known(o.on_decline) || o.on_decline === o.key) {
        ctx.addIssue({
          code: 'custom',
          path: ['offers', i, 'on_decline'],
          message: 'unknown offer',
        });
      }
    });
  });
export type CheckoutDefinition = z.infer<typeof checkoutDefinitionSchema>;
export type CheckoutDefinitionInput = z.input<typeof checkoutDefinitionSchema>;

export function defaultCheckoutDefinition(): CheckoutDefinition {
  return checkoutDefinitionSchema.parse({});
}

export const CHECKOUT_STATUSES = ['draft', 'active', 'archived'] as const;
export type CheckoutStatus = (typeof CHECKOUT_STATUSES)[number];
