import type { StripeSettings } from '@amable/api-types';
import type { CrmContext } from '../../crm/context';
import { CrmError, invalid } from '../../crm/errors';
import { parseJson, toIso } from '../../crm/util';

/**
 * Stripe account of the tenant (its own API keys), one `tenant_meta` row.
 * Secrets arrive already encrypted by the worker (SecretBox, bound to the
 * tenant id): the Durable Object never sees them in clear.
 */
export interface StoredStripeAccount {
  tenant_id: string;
  publishable_key: string;
  secret_enc: string;
  secret_hint: string;
  /** Stripe account verified using this exact credential. */
  credential_account_id?: string | null;
  webhook_enc: string | null;
  webhook_hint: string | null;
  /** Endpoint the CRM created in the Stripe account (null: secret entered by hand). */
  webhook_endpoint_id: string | null;
  /** Stripe Managed Payments: card payments go through Stripe Checkout, Stripe handles the taxes. */
  managed: boolean;
  /** Stripe tax code of products without their own (empty: the Stripe account default). */
  default_tax_code: string;
  updated_at: number;
}

const META_KEY = 'commerce_stripe';
/** Test keys of the private test links: never used for a real purchase. */
const TEST_META_KEY = 'commerce_stripe_test';

export function stripeAccountAd(tenantId: string, kind: 'secret' | 'webhook'): string {
  return `stripe-${kind}:${tenantId}`;
}

export function readStripeAccount(ctx: CrmContext): StoredStripeAccount | null {
  return readAccount(ctx, META_KEY);
}

/**
 * Account of the test links: its own test keys or, when the workspace still
 * runs on test keys, those. Payments stay in the page (no Managed Payments).
 */
export function readStripeTestAccount(ctx: CrmContext): StoredStripeAccount | null {
  const own = readAccount(ctx, TEST_META_KEY);
  if (own !== null) return own;
  const main = readStripeAccount(ctx);
  return main === null || modeOf(main.publishable_key) === 'live' ? null : { ...main, managed: false };
}

export function stripeTestAccount(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): StoredStripeAccount | null {
  return readStripeTestAccount(ctx);
}

export function saveStripeTestAccount(
  ctx: CrmContext,
  input: { tenantId: string; publishableKey: string; secret: { enc: string; hint: string } },
): Omit<StripeSettings, 'webhook_url'> {
  const value: StoredStripeAccount = {
    tenant_id: input.tenantId,
    publishable_key: input.publishableKey,
    secret_enc: input.secret.enc,
    secret_hint: input.secret.hint,
    webhook_enc: null,
    webhook_hint: null,
    webhook_endpoint_id: null,
    managed: false,
    default_tax_code: '',
    updated_at: ctx.now(),
  };
  ctx.db.run(
    `INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    TEST_META_KEY,
    JSON.stringify(value),
  );
  return stripeSettings(ctx);
}

export function clearStripeTestAccount(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): Omit<StripeSettings, 'webhook_url'> {
  ctx.db.run(`DELETE FROM tenant_meta WHERE key = ?`, TEST_META_KEY);
  return stripeSettings(ctx);
}

function readAccount(ctx: CrmContext, key: string): StoredStripeAccount | null {
  const row = ctx.db.all<{ value: string }>(
    `SELECT value FROM tenant_meta WHERE key = ?`,
    key,
  )[0];
  if (row === undefined) return null;
  const parsed = parseJson<Partial<StoredStripeAccount>>(row.value, {});
  if (
    typeof parsed.tenant_id !== 'string' ||
    typeof parsed.publishable_key !== 'string' ||
    typeof parsed.secret_enc !== 'string'
  ) {
    return null;
  }
  return {
    tenant_id: parsed.tenant_id,
    publishable_key: parsed.publishable_key,
    secret_enc: parsed.secret_enc,
    secret_hint: parsed.secret_hint ?? '',
    credential_account_id:
      typeof parsed.credential_account_id === 'string' ? parsed.credential_account_id : null,
    webhook_enc: parsed.webhook_enc ?? null,
    webhook_hint: parsed.webhook_hint ?? null,
    webhook_endpoint_id: parsed.webhook_endpoint_id ?? null,
    managed: parsed.managed === true,
    default_tax_code: typeof parsed.default_tax_code === 'string' ? parsed.default_tax_code : '',
    updated_at: parsed.updated_at ?? 0,
  };
}

export function stripeAccount(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): StoredStripeAccount | null {
  return readStripeAccount(ctx);
}

function modeOf(publishableKey: string): 'live' | 'test' {
  return publishableKey.startsWith('pk_live_') ? 'live' : 'test';
}

function savedPaymentMethods(ctx: CrmContext): number {
  return (
    ctx.db.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM crm_subscriptions WHERE stripe_payment_method_id IS NOT NULL AND status != 'cancelled'`,
    )[0]?.n ?? 0
  );
}

export function stripeSettings(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): Omit<StripeSettings, 'webhook_url'> {
  const account = readStripeAccount(ctx);
  const own = readAccount(ctx, TEST_META_KEY);
  const test = {
    test_publishable_key: own?.publishable_key ?? null,
    test_secret_key_hint: own?.secret_hint ?? null,
    test_ready: readStripeTestAccount(ctx) !== null,
  };
  if (account === null) {
    return {
      ...test,
      configured: false,
      mode: null,
      publishable_key: null,
      secret_key_hint: null,
      webhook_secret_hint: null,
      webhook_managed: false,
      updated_at: null,
      saved_payment_methods: savedPaymentMethods(ctx),
      managed_payments: false,
      default_tax_code: '',
    };
  }
  return {
    ...test,
    configured: true,
    mode: modeOf(account.publishable_key),
    publishable_key: account.publishable_key,
    secret_key_hint: account.secret_hint,
    webhook_secret_hint: account.webhook_hint,
    webhook_managed: account.webhook_endpoint_id !== null,
    updated_at: toIso(account.updated_at),
    saved_payment_methods: savedPaymentMethods(ctx),
    managed_payments: account.managed,
    default_tax_code: account.default_tax_code,
  };
}

/**
 * Account and mode the saved Stripe references (customers, cards, intents)
 * belong to. Kept apart from the keys so it survives a disconnect.
 */
interface StripeIdentity {
  mode: 'live' | 'test';
  account_id: string | null;
}

const IDENTITY_KEY = 'commerce_stripe_identity';

function readIdentity(ctx: CrmContext): StripeIdentity | null {
  const row = ctx.db.all<{ value: string }>(
    `SELECT value FROM tenant_meta WHERE key = ?`,
    IDENTITY_KEY,
  )[0];
  return row === undefined ? null : parseJson<StripeIdentity | null>(row.value, null);
}

/** Use the verified account and mode across key rotations. Older connections retain their key identity. */
export function stripeRenewalAccount(ctx: CrmContext, _input: Record<string, never> = {}) {
  const account = readStripeAccount(ctx);
  if (account === null) return null;
  return {
    ...account,
    mode: modeOf(account.publishable_key),
    verifiedAccountId: account.credential_account_id ?? null,
  };
}

/**
 * Customers and cards of another Stripe account or mode do not exist on the
 * new one ("No such customer"): drop them, stop the automatic charges that
 * relied on them and end the purchases still waiting on the old intents.
 */
function forgetStripeReferences(ctx: CrmContext): void {
  const now = ctx.now();
  ctx.db.run(`DELETE FROM crm_stripe_customers`);
  ctx.db.run(
    `UPDATE crm_orders SET next_charge_at = NULL
     WHERE next_charge_at IS NOT NULL AND subscription_id IN
       (SELECT id FROM crm_subscriptions WHERE stripe_payment_method_id IS NOT NULL)`,
  );
  ctx.db.run(
    `UPDATE crm_subscriptions SET stripe_customer_id = NULL, stripe_payment_method_id = NULL, updated_at = ?
     WHERE stripe_customer_id IS NOT NULL OR stripe_payment_method_id IS NOT NULL`,
    now,
  );
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET status = 'completed', current_offer = NULL, pending_offer = NULL,
       pending_intent_id = NULL, completed_at = ?, updated_at = ? WHERE status = 'paid'`,
    now,
    now,
  );
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET stripe_customer_id = NULL, intent_kind = NULL, intent_id = NULL,
       expires_at = MIN(expires_at, ?), updated_at = ? WHERE status = 'open'`,
    now,
    now,
  );
}

export function saveStripeAccount(
  ctx: CrmContext,
  input: {
    tenantId: string;
    publishableKey: string;
    /** From the secret key just verified; null when the secret is kept or the key may not read it. */
    accountId?: string | null;
    secret: { enc: string; hint: string } | null;
    /** `endpointId`: the endpoint the worker created in Stripe for this secret (absent: entered by hand). */
    webhook: { enc: string; hint: string; endpointId?: string | null } | null;
  },
): Omit<StripeSettings, 'webhook_url'> {
  const stored = readStripeAccount(ctx);
  const previous =
    readIdentity(ctx) ??
    (stored === null ? null : { mode: modeOf(stored.publishable_key), account_id: null });
  const accountId = input.accountId ?? null;
  const identity: StripeIdentity = {
    mode: modeOf(input.publishableKey),
    account_id: accountId ?? previous?.account_id ?? null,
  };
  const changed =
    previous !== null &&
    (previous.mode !== identity.mode ||
      (previous.account_id !== null && accountId !== null && previous.account_id !== accountId));
  if (changed && input.secret === null)
    throw invalid('secret_key', 'enter the secret key of the new mode');
  if (changed) forgetStripeReferences(ctx);
  ctx.db.run(
    `INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    IDENTITY_KEY,
    JSON.stringify(identity),
  );
  const current = stored;
  const secret =
    input.secret ??
    (current === null ? null : { enc: current.secret_enc, hint: current.secret_hint });
  if (secret === null) throw invalid('secret_key', 'secret_key is required');
  // The signing secret of another account or mode would reject every event: it is not kept.
  const webhook =
    input.webhook ??
    (changed || current === null || current.webhook_enc === null
      ? null
      : {
          enc: current.webhook_enc,
          hint: current.webhook_hint ?? '',
          endpointId: current.webhook_endpoint_id,
        });
  const value: StoredStripeAccount = {
    tenant_id: input.tenantId,
    publishable_key: input.publishableKey,
    secret_enc: secret.enc,
    secret_hint: secret.hint,
    credential_account_id: input.secret === null ? (current?.credential_account_id ?? null) : accountId,
    webhook_enc: webhook?.enc ?? null,
    webhook_hint: webhook?.hint ?? null,
    webhook_endpoint_id: webhook?.endpointId ?? null,
    managed: current?.managed ?? false,
    default_tax_code: current?.default_tax_code ?? '',
    updated_at: ctx.now(),
  };
  ctx.db.run(
    `INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    META_KEY,
    JSON.stringify(value),
  );
  return { ...stripeSettings(ctx), account_changed: changed };
}

export function setManagedPayments(
  ctx: CrmContext,
  input: { managed?: boolean; defaultTaxCode?: string },
): Omit<StripeSettings, 'webhook_url'> {
  const current = readStripeAccount(ctx);
  if (current === null) throw invalid('managed_payments', 'connect Stripe first');
  if (input.managed === true && !current.managed) {
    const billingCheckout = ctx.db.all<{ id: string }>(
      `SELECT id FROM crm_checkouts
       WHERE deleted_at IS NULL AND status = 'active'
         AND json_extract(definition, '$.settings.billing_enabled') = 1
       LIMIT 1`,
    )[0];
    if (billingCheckout !== undefined) {
      throw new CrmError(
        'conflict',
        'Stripe Managed Payments cannot be enabled while Fatture in Cloud billing is active on a checkout',
      );
    }
  }
  const value: StoredStripeAccount = {
    ...current,
    managed: input.managed ?? current.managed,
    default_tax_code: input.defaultTaxCode ?? current.default_tax_code,
    updated_at: ctx.now(),
  };
  ctx.db.run(`UPDATE tenant_meta SET value = ? WHERE key = ?`, JSON.stringify(value), META_KEY);
  return stripeSettings(ctx);
}

// ------------------------------------------------------ payment method domains

/**
 * Domains registered in the Stripe account for wallets (Apple Pay, Google
 * Pay): registration happens in the worker, the outcome is kept here per
 * publishable key so a new key or mode starts over. A failure is retried
 * after a day.
 */
interface PaymentDomains {
  publishable_key: string;
  hosts: Record<string, { ok: boolean; at: number }>;
}

const DOMAINS_KEY = 'commerce_stripe_domains';
const DOMAIN_RETRY_MS = 86_400_000;
const MAX_DOMAINS = 200;

function readPaymentDomains(ctx: CrmContext, publishableKey: string): PaymentDomains {
  const row = ctx.db.all<{ value: string }>(
    `SELECT value FROM tenant_meta WHERE key = ?`,
    DOMAINS_KEY,
  )[0];
  const parsed = parseJson<Partial<PaymentDomains>>(row?.value, {});
  return parsed.publishable_key === publishableKey &&
    typeof parsed.hosts === 'object' &&
    parsed.hosts !== null
    ? { publishable_key: publishableKey, hosts: parsed.hosts }
    : { publishable_key: publishableKey, hosts: {} };
}

/** Hosts not to register again now: registered, or failed less than a day ago. */
export function settledPaymentDomains(ctx: CrmContext, publishableKey: string): string[] {
  const now = ctx.now();
  return Object.entries(readPaymentDomains(ctx, publishableKey).hosts)
    .filter(([, h]) => h.ok || now - h.at < DOMAIN_RETRY_MS)
    .map(([host]) => host);
}

export function recordPaymentDomain(
  ctx: CrmContext,
  input: { publishableKey: string; host: string; ok: boolean },
): { ok: true } {
  const current = readStripeAccount(ctx);
  if (current === null || current.publishable_key !== input.publishableKey) return { ok: true };
  const domains = readPaymentDomains(ctx, input.publishableKey);
  const hosts = { ...domains.hosts, [input.host]: { ok: input.ok, at: ctx.now() } };
  const kept = Object.entries(hosts)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_DOMAINS);
  ctx.db.run(
    `INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    DOMAINS_KEY,
    JSON.stringify({ publishable_key: input.publishableKey, hosts: Object.fromEntries(kept) }),
  );
  return { ok: true };
}

export function clearStripeAccount(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): { deleted: true } {
  ctx.db.run(`DELETE FROM tenant_meta WHERE key = ?`, META_KEY);
  return { deleted: true };
}
