import { toStripeAmount } from '@amable/api-types/currencies';
import { collectMeta, collectTracking, initialValues } from '@amable/forms/widget/capture';
import { FieldRow } from '@amable/forms/widget/fields';
import type { WidgetStrings } from '@amable/forms/strings';
import { EMAIL_RE, validateSubmission, visibleFieldKeys } from '@amable/forms/validate';
import { formatLocale } from '@amable/i18n/locale';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { countryOptions } from '../countries';
import { paymentMethodTypesFor } from '../payment-methods';
import type { ContactFieldMode } from '../schema';
import type {
  AddressSuggestion,
  BankTransferDetails,
  BillingProfile,
  PublicBump,
  PublicCheckoutConfig,
  PublicCheckoutItem,
  Quote,
  QuoteLine,
} from '../public';
import type { CheckoutLocale, CheckoutStrings } from '../strings';
import type { CheckoutApi } from './api';
import { BankDetails } from './BankDetails';
import { everyLabel, fill, formatMoney } from './format';
import {
  createSessionToken,
  followNext,
  navigate,
  sessionTokenFromUrl,
  storedToken,
  storeToken,
  withParam,
} from './nav';
import { appearanceOf, loadStripe, type StripeElements, type StripeJs } from './stripe';
import { PAYMENT_SLOT } from './styles';

export interface CheckoutProps {
  config: PublicCheckoutConfig;
  api: CheckoutApi;
  strings: CheckoutStrings;
  fieldStrings: WidgetStrings;
  locale: CheckoutLocale;
  host: HTMLElement;
  /** Light-DOM node slotted into the shadow root, where the Payment Element mounts. */
  paymentHost: HTMLElement;
  /** Builder preview: no network, no payment. */
  preview: boolean;
}

interface Selection {
  items: string[];
  quantities: Record<string, number>;
  bumps: string[];
}

type Buyer = Record<
  | 'email'
  | 'given_name'
  | 'family_name'
  | 'phone'
  | 'company_name'
  | 'address_line1'
  | 'address_line2'
  | 'address_city'
  | 'address_postal_code'
  | 'address_region'
  | 'address_country',
  string
>;

type Done = { message: string; order: string | null; bank: BankTransferDetails | null };

type Method = 'card' | 'bank_transfer';

const EU_COUNTRIES = new Set([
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

function isEuropeanUnionCountry(country: string): boolean {
  return EU_COUNTRIES.has(country);
}

function FormInput({
  id,
  label,
  value,
  error,
  type = 'text',
  required = true,
  autoComplete = 'off',
  onInput,
}: {
  id: string;
  label: string;
  value: string;
  error: string | undefined;
  type?: 'text' | 'email' | 'tel';
  required?: boolean;
  autoComplete?: string;
  onInput: (value: string) => void;
}) {
  const errorId = `${id}-error`;
  const shared = {
    id,
    class: 'af-input',
    autoComplete,
    value,
    required,
    'aria-invalid': error !== undefined,
    'aria-describedby': error === undefined ? undefined : errorId,
    onInput: (event: { target: EventTarget | null }) =>
      onInput((event.target as HTMLInputElement).value),
  };
  return (
    <div
      class={`af-field${error !== undefined ? ' af-invalid' : ''}`}
      data-af-invalid={error === undefined ? undefined : ''}
    >
      <label class="af-label" for={id}>
        {label}
      </label>
      {type === 'email' ? (
        <input {...shared} type="email" />
      ) : type === 'tel' ? (
        <input {...shared} type="tel" />
      ) : (
        <input {...shared} type="text" />
      )}
      {error !== undefined ? (
        <div id={errorId} class="af-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

function initialSelection(config: PublicCheckoutConfig): Selection {
  const items =
    config.settings.item_selection === 'one'
      ? [(config.items.find((i) => i.preselected) ?? config.items[0])?.id ?? ''].filter(
          (id) => id !== '',
        )
      : config.settings.item_selection === 'any'
        ? config.items.filter((i) => i.preselected).map((i) => i.id)
        : config.items.map((i) => i.id);
  return { items, quantities: {}, bumps: config.bumps.filter((b) => b.checked).map((b) => b.id) };
}

function initialBuyer(config: PublicCheckoutConfig): Buyer {
  const params = new URLSearchParams(location.search);
  const get = (...keys: string[]) => {
    for (const key of keys) {
      const value = params.get(key);
      if (value !== null && value.trim() !== '') return value.slice(0, 200);
    }
    return '';
  };
  const text = (...keys: string[]) => get(...keys).trim();
  const country = text('country', 'address_country', 'paese', 'nazione').toUpperCase();
  // An unencoded "+" in the URL arrives as a space: `?phone=+39333…` reads " 39333…".
  const phone = get('phone', 'tel', 'telefono', 'cellulare');
  return {
    email: text('email'),
    given_name: text('given_name', 'first_name', 'firstname', 'nome', 'name'),
    family_name: text('family_name', 'last_name', 'lastname', 'surname', 'cognome'),
    phone: /^ \d/.test(phone) ? `+${phone.slice(1)}` : phone.trim(),
    company_name: text('company', 'company_name', 'azienda', 'ragione_sociale'),
    address_line1: text('address', 'address_line1', 'street', 'indirizzo', 'via'),
    address_line2: text('address_line2', 'address2'),
    address_city: text('city', 'address_city', 'citta', 'città', 'comune'),
    address_postal_code: text('postal_code', 'address_postal_code', 'zip', 'cap'),
    address_region: text('region', 'address_region', 'state', 'provincia'),
    address_country: /^[A-Z]{2}$/.test(country) ? country : config.contact.default_country,
  };
}

function initialBilling(country = ''): BillingProfile {
  return {
    customer_type: 'private',
    company_name: '',
    tax_code: '',
    vat_number: '',
    vat_country: country,
    fiscal_id: '',
    delivery_method: 'sdi',
    pec: '',
    sdi_code: '',
  };
}

/** Before (or without) the server quote: list prices, no promo nor taxes. */
function localQuote(config: PublicCheckoutConfig, selection: Selection): Quote {
  const lines: QuoteLine[] = [];
  let recurring: Quote['recurring'] = null;
  const line = (name: string, amount: number, quantity: number, kind: QuoteLine['kind']) =>
    lines.push({
      name,
      quantity,
      subtotal_minor: amount,
      discount_minor: 0,
      total_minor: amount,
      kind,
    });
  for (const item of config.items) {
    if (!selection.items.includes(item.id)) continue;
    const quantity = selection.quantities[item.id] ?? item.quantity;
    const r = item.recurring;
    if (r !== null) {
      recurring = {
        amount_minor: item.unit_price_minor * quantity,
        interval: r.interval,
        interval_count: r.interval_count,
        trial_days: r.trial_days,
        discounted_periods: null,
        discounted_amount_minor: null,
      };
      if (r.trial_days > 0) line(item.name, 0, quantity, 'trial');
      else line(item.name, item.unit_price_minor * quantity, quantity, 'item');
      if (r.setup_fee_minor > 0) line(item.name, r.setup_fee_minor, 1, 'setup_fee');
    } else line(item.name, item.unit_price_minor * quantity, quantity, 'item');
  }
  for (const bump of config.bumps) {
    if (selection.bumps.includes(bump.id))
      line(bump.title, bump.unit_price_minor * bump.quantity, bump.quantity, 'bump');
  }
  const total = lines.reduce((sum, l) => sum + l.total_minor, 0);
  return {
    currency: config.currency,
    lines,
    subtotal_minor: total,
    discount_minor: 0,
    tax_minor: 0,
    prices_include_vat: config.settings.billing_enabled,
    total_minor: total,
    recurring,
    promo: null,
    discounts: [],
  };
}

/** This page without the parameters a previous payment return left on it. */
function cleanReturnUrl(): string {
  const url = new URL(location.href);
  for (const key of [
    'amb_cs',
    'redirect_status',
    'payment_intent',
    'payment_intent_client_secret',
    'setup_intent',
    'setup_intent_client_secret',
  ]) {
    url.searchParams.delete(key);
  }
  return url.toString();
}

function modeLabel(mode: ContactFieldMode, label: string): string {
  return mode === 'required' ? `${label} *` : label;
}

/** Server error path -> the widget's field key (custom fields use their own key). */
function fieldKeyOf(path: string): string {
  if (path.startsWith('values.')) return path.slice(7);
  if (path.startsWith('buyer.address.')) return `address_${path.slice(14)}`;
  if (path.startsWith('buyer.')) return path.slice(6);
  return path;
}

const BUYER_KEYS: ReadonlySet<string> = new Set([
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
]);

export function Checkout({
  config,
  api,
  strings,
  fieldStrings,
  locale,
  host,
  paymentHost,
  preview,
}: CheckoutProps) {
  const money = (minor: number) =>
    formatMoney(minor, config.currency, formatLocale(locale, navigator.languages));
  const promoParam = config.settings.promo_param;
  const [selection, setSelection] = useState<Selection>(() => initialSelection(config));
  const [buyer, setBuyer] = useState<Buyer>(() => initialBuyer(config));
  const [billing, setBilling] = useState<BillingProfile>(() =>
    initialBilling(initialBuyer(config).address_country),
  );
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    // Custom fields without their own URL parameter are filled from `?<field key>=`.
    initialValues(
      config.fields.map((f) => (f.prefill_param === '' ? { ...f, prefill_param: f.key } : f)),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [terms, setTerms] = useState(false);
  const [promoInput, setPromoInput] = useState(() =>
    config.settings.promo_codes && promoParam !== ''
      ? (new URLSearchParams(location.search).get(promoParam) ?? '').slice(0, 64)
      : '',
  );
  const [promoCode, setPromoCode] = useState(promoInput);
  const [quote, setQuote] = useState<Quote>(() => localQuote(config, initialSelection(config)));
  const [alert, setAlert] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [stripeReady, setStripeReady] = useState(false);
  const stripe = useRef<{ js: StripeJs; elements: StripeElements } | null>(null);
  const attemptToken = useRef('');
  const mountedAt = useRef(Date.now());
  const hp = useRef<HTMLInputElement>(null);
  const sentLead = useRef('');
  const leadTimer = useRef<number | undefined>(undefined);
  const twoStep = config.settings.two_step;
  // Back from a redirect (3DS, bank page) the details were already sent: resume at payment.
  const [step, setStep] = useState<1 | 2>(() =>
    twoStep &&
    !preview &&
    sessionTokenFromUrl() !== '' &&
    new URLSearchParams(location.search).get('redirect_status') !== null
      ? 2
      : 1,
  );
  /** Fields collected in step 1 of the two-step checkout. */
  const isStep1Key = (key: string) =>
    BUYER_KEYS.has(key) || key.startsWith('billing_') || config.fields.some((f) => f.key === key);

  const [chosen, setChosen] = useState<Method>(config.payments.card ? 'card' : 'bank_transfer');
  const hasPlan = config.items.some((i) => i.recurring !== null && selection.items.includes(i.id));
  const intentMode: 'payment' | 'setup' | 'none' =
    quote.total_minor > 0 ? 'payment' : hasPlan ? 'setup' : 'none';
  // Subscriptions renew on the saved card: never by bank transfer.
  const bankOffered = config.payments.bank_transfer && !hasPlan;
  const method: Method = chosen === 'bank_transfer' && !bankOffered ? 'card' : chosen;
  const redirectCard = config.payments.card_flow === 'redirect';
  /** The Payment Element is only there for in-page card payments. */
  const elementMode = method === 'card' && !redirectCard ? intentMode : 'none';
  const needsStripe = method === 'card' && intentMode !== 'none';
  const saveCard = hasPlan || config.offers_enabled;
  const methodChoice = config.payments.stripe_methods;
  const methodTypes = paymentMethodTypesFor(methodChoice, saveCard || elementMode === 'setup');
  const methodKey = methodTypes === null ? '' : methodTypes.join(',');
  const visible = visibleFieldKeys(config.fields, values);
  const selectionKey = JSON.stringify(selection);

  useEffect(() => {
    collectTracking();
  }, []);

  // Back from a redirect-based payment method (bank page): settle and move on.
  useEffect(() => {
    if (preview) return;
    const params = new URLSearchParams(location.search);
    const token = sessionTokenFromUrl();
    if (token === '' || params.get('redirect_status') === null) return;
    setBusy(true);
    void api.complete(token).then((result) => {
      setBusy(false);
      if (!result.ok || result.value.status === 'failed') {
        setAlert(
          result.ok && result.value.message !== null ? result.value.message : strings.paymentFailed,
        );
        return;
      }
      finish(
        token,
        result.value.next,
        result.value.status === 'processing' ? strings.processing : result.value.success_message,
        result.value.order_number,
        result.value.bank_transfer,
      );
    });
  }, []);

  useEffect(() => {
    const local = localQuote(config, selection);
    if (preview) {
      setQuote(local);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void api
        .quote(config.id, selection, promoCode, method)
        .then((result) => setQuote(result.ok ? result.value : local));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [selectionKey, promoCode, method]);

  // Abandoned cart: the email (with name, phone and cart) is saved once typed, before paying.
  const appliedPromo = quote.promo?.applied === true ? quote.promo.code : '';
  const leadEnabled = !preview && config.settings.abandoned_cart?.enabled === true;
  const sendLead = () => {
    window.clearTimeout(leadTimer.current);
    const email = buyer.email.trim();
    if (!leadEnabled || !EMAIL_RE.test(email)) return;
    const payload = {
      selection,
      promo_code: appliedPromo,
      buyer: {
        email,
        given_name: buyer.given_name,
        family_name: buyer.family_name,
        phone: buyer.phone,
      },
    };
    const key = JSON.stringify(payload);
    if (key === sentLead.current) return;
    sentLead.current = key;
    void api.lead(config.id, {
      ...payload,
      tracking: collectTracking(),
      meta: collectMeta(host),
      hp: hp.current?.value ?? '',
    });
  };
  useEffect(() => {
    if (!leadEnabled || !EMAIL_RE.test(buyer.email.trim())) return undefined;
    leadTimer.current = window.setTimeout(sendLead, 1500);
    return () => window.clearTimeout(leadTimer.current);
  }, [buyer.email, buyer.given_name, buyer.family_name, buyer.phone, selectionKey, appliedPromo]);

  // Payment Element: created once Stripe.js is there, updated when the amount or the mode change.
  useEffect(() => {
    if (preview || config.stripe_publishable_key === null || elementMode === 'none') return;
    const options = {
      mode: elementMode,
      currency: config.currency.toLowerCase(),
      ...(elementMode === 'payment'
        ? {
            amount: toStripeAmount(quote.total_minor, config.currency),
            setupFutureUsage: saveCard ? ('off_session' as const) : null,
          }
        : {}),
      ...(methodTypes === null ? {} : { paymentMethodTypes: methodTypes }),
    };
    if (stripe.current !== null) {
      stripe.current.elements.update(options);
      return;
    }
    let cancelled = false;
    void loadStripe(config.stripe_publishable_key, locale)
      .then((js) => {
        if (cancelled || stripe.current !== null) return;
        const elements = js.elements({ ...options, appearance: appearanceOf(config.style) });
        elements
          .create('payment', {
            layout: 'tabs',
            ...(methodChoice.wallets ? {} : { wallets: { applePay: 'never', googlePay: 'never' } }),
          })
          .mount(paymentHost);
        stripe.current = { js, elements };
        setStripeReady(true);
      })
      .catch(() => setAlert(strings.loadError));
    return () => {
      cancelled = true;
    };
  }, [elementMode, quote.total_minor, saveCard, methodKey]);

  useEffect(() => {
    paymentHost.style.display = elementMode === 'none' ? 'none' : '';
  }, [elementMode]);

  const finish = (
    token: string,
    next: Parameters<typeof followNext>[1] | null,
    message: string,
    order: string | null,
    bank: BankTransferDetails | null = null,
  ) => {
    attemptToken.current = '';
    storeToken(config.id, null);
    if (next !== null && followNext(api, next, token) === 'navigating') {
      setDone({ message: strings.redirecting, order: null, bank: null });
      return;
    }
    const paidMessage =
      message !== '' ? message : config.settings.success_message || strings.success;
    setDone({ message: bank !== null ? strings.bankPending : paidMessage, order, bank });
  };

  const setBuyerField = (key: keyof Buyer, value: string) => {
    setBuyer((prev) => ({ ...prev, [key]: value }));
    if (key === 'address_country') setBilling(initialBilling(value));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const setBillingField = (key: keyof BillingProfile, value: string) => {
    setBilling((prev) => ({ ...prev, [key]: value }));
    const errorKey = `billing_${key}`;
    setErrors((prev) => {
      if (!(errorKey in prev)) return prev;
      const next = { ...prev };
      delete next[errorKey];
      return next;
    });
  };

  const setValue = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const fieldError = (code: string) =>
    Object.hasOwn(fieldStrings.fieldErrors, code)
      ? fieldStrings.fieldErrors[code as keyof typeof fieldStrings.fieldErrors]
      : fieldStrings.fieldErrors.invalid_value;

  const localCheck = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const c = config.contact;
    if (buyer.email.trim() === '') out['email'] = fieldError('required');
    else if (!EMAIL_RE.test(buyer.email.trim())) out['email'] = fieldError('invalid_email');
    const need = (mode: ContactFieldMode, keys: Array<keyof Buyer>) => {
      if (mode !== 'required') return;
      for (const key of keys) if (buyer[key].trim() === '') out[key] = fieldError('required');
    };
    need(c.name, ['given_name', 'family_name']);
    need(c.phone, ['phone']);
    need(c.company, ['company_name']);
    need(c.address, ['address_line1', 'address_city', 'address_postal_code', 'address_country']);
    if (config.settings.billing_enabled) {
      const country = buyer.address_country;
      const isItalian = country === 'IT';
      const value = (key: keyof BillingProfile) => billing[key].trim();
      const required = (key: keyof BillingProfile) => {
        if (value(key) === '') out[`billing_${key}`] = fieldError('required');
      };
      if (billing.customer_type === 'business') {
        required('company_name');
        if (isItalian) {
          required('vat_number');
          if (value('vat_number') !== '' && !/^\d{11}$/.test(value('vat_number')))
            out['billing_vat_number'] = fieldError('invalid_value');
          if (value('tax_code') !== '' && !/^[A-Za-z0-9]{16}$/.test(value('tax_code')))
            out['billing_tax_code'] = fieldError('invalid_value');
          if (billing.delivery_method === 'pec') {
            required('pec');
            if (value('pec') !== '' && !EMAIL_RE.test(value('pec')))
              out['billing_pec'] = fieldError('invalid_email');
          } else {
            required('sdi_code');
            if (value('sdi_code') !== '' && !/^[A-Za-z0-9]{7}$/.test(value('sdi_code')))
              out['billing_sdi_code'] = fieldError('invalid_value');
          }
        } else {
          if (isEuropeanUnionCountry(country)) {
            required('vat_number');
            required('vat_country');
            if (value('vat_country') !== '' && !EU_COUNTRIES.has(value('vat_country')))
              out['billing_vat_country'] = fieldError('invalid_value');
            if (
              value('vat_number') !== '' &&
              !/^[A-Za-z0-9][A-Za-z0-9 .-]{1,31}$/.test(value('vat_number'))
            )
              out['billing_vat_number'] = fieldError('invalid_value');
          } else required('fiscal_id');
        }
      } else if (isItalian) {
        required('tax_code');
        if (value('tax_code') !== '' && !/^[A-Za-z0-9]{16}$/.test(value('tax_code')))
          out['billing_tax_code'] = fieldError('invalid_value');
      }
    }
    const custom = validateSubmission(config, values);
    if (!custom.ok)
      for (const [key, code] of Object.entries(custom.errors)) out[key] = fieldError(code);
    if (config.settings.terms_url !== '' && !terms) out['terms_accepted'] = strings.termsRequired;
    return out;
  };

  const showErrors = (found: Record<string, string>) => {
    if (twoStep && Object.keys(found).some(isStep1Key)) setStep(1);
    setErrors(found);
    setAlert(
      found['terms_accepted'] !== undefined && Object.keys(found).length === 1
        ? strings.termsRequired
        : strings.fixErrors,
    );
    window.setTimeout(
      () =>
        host.shadowRoot
          ?.querySelector<HTMLElement>(
            '[data-af-invalid] input, [data-af-invalid] select, [data-af-invalid] textarea',
          )
          ?.focus(),
      30,
    );
  };

  const goToStep = (next: 1 | 2) => {
    setAlert('');
    setStep(next);
    if (host.getBoundingClientRect().top < 0)
      host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const onContinue = () => {
    setAlert('');
    if (config.settings.item_selection === 'any' && selection.items.length === 0) {
      setAlert(strings.pickAtLeastOne);
      return;
    }
    const found = Object.fromEntries(
      Object.entries(localCheck()).filter(([key]) => isStep1Key(key)),
    );
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }
    sendLead();
    goToStep(2);
  };

  const onSubmit = async (event: Event) => {
    event.preventDefault();
    if (busy) return;
    if (twoStep && step === 1) {
      onContinue();
      return;
    }
    setAlert('');
    if (config.settings.item_selection === 'any' && selection.items.length === 0) {
      setAlert(strings.pickAtLeastOne);
      return;
    }
    const found = localCheck();
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }
    if (preview) {
      setAlert(strings.previewNotice);
      return;
    }
    if (needsStripe && config.stripe_publishable_key === null) {
      setAlert(strings.stripeMissing);
      return;
    }
    setBusy(true);
    try {
      const s = stripe.current;
      if (elementMode !== 'none') {
        if (s === null) {
          setAlert(strings.loadError);
          return;
        }
        const submitted = await s.elements.submit();
        if (submitted.error !== undefined) {
          setAlert(submitted.error.message ?? strings.paymentFailed);
          return;
        }
      }
      const requestToken = storedToken(config.id) || attemptToken.current || createSessionToken();
      attemptToken.current = requestToken;
      storeToken(config.id, requestToken);
      const custom = validateSubmission(config, values);
      const result = await api.session(config.id, {
        selection,
        promo_code: quote.promo?.applied === true ? quote.promo.code : '',
        buyer: {
          email: buyer.email,
          given_name: buyer.given_name,
          family_name: buyer.family_name,
          phone: buyer.phone,
          company_name: buyer.company_name,
          address: {
            line1: buyer.address_line1,
            line2: buyer.address_line2,
            city: buyer.address_city,
            postal_code: buyer.address_postal_code,
            region: buyer.address_region,
            country: buyer.address_country,
          },
        },
        ...(config.settings.billing_enabled ? { billing } : {}),
        // Checkout fields are never file fields (schema), so no value is a file list.
        values: custom.ok
          ? (custom.values as Record<string, string | number | boolean | string[]>)
          : {},
        tracking: collectTracking(),
        meta: collectMeta(host),
        terms_accepted: terms,
        payment_method: method,
        return_url: cleanReturnUrl(),
        session_token: requestToken,
        hp: hp.current?.value ?? '',
        elapsed_ms: Math.min(Date.now() - mountedAt.current, 86_400_000),
      });
      if (!result.ok) {
        const f = result.failure;
        if (f.error === 'validation_failed' && f.details.length > 0) {
          const mapped: Record<string, string> = {};
          for (const d of f.details) {
            const key = fieldKeyOf(d.path);
            mapped[key] =
              key === 'terms_accepted'
                ? strings.termsRequired
                : key === 'promo_code'
                  ? d.message
                  : fieldError(d.message);
          }
          showErrors(mapped);
        } else if (f.error === 'domain_not_allowed') setAlert(strings.domainNotAllowed);
        else if (f.error === 'stripe_not_configured') setAlert(strings.stripeMissing);
        else if (f.status === 0) setAlert(strings.networkError);
        else if (f.status === 404) setAlert(strings.notFound);
        else setAlert(f.message !== '' && f.status < 500 ? f.message : strings.genericError);
        return;
      }
      const { session_token: token, intent } = result.value;
      attemptToken.current = token;
      storeToken(config.id, token);
      setQuote(result.value.quote);
      if (intent.kind === 'redirect' && intent.redirect_url !== null) {
        setDone({ message: strings.redirecting, order: null, bank: null });
        navigate(intent.redirect_url);
        return;
      }
      if (
        (intent.kind === 'payment' || intent.kind === 'setup') &&
        s !== null &&
        intent.client_secret !== null
      ) {
        const confirmParams = {
          return_url: withParam(location.href, 'amb_cs', token),
          payment_method_data: {
            billing_details: {
              email: buyer.email,
              name: `${buyer.given_name} ${buyer.family_name}`.trim(),
            },
          },
        };
        const confirmed =
          intent.kind === 'payment'
            ? await s.js.confirmPayment({
                elements: s.elements,
                clientSecret: intent.client_secret,
                confirmParams,
                redirect: 'if_required',
              })
            : await s.js.confirmSetup({
                elements: s.elements,
                clientSecret: intent.client_secret,
                confirmParams,
                redirect: 'if_required',
              });
        if (confirmed.error !== undefined) {
          setAlert(confirmed.error.message ?? strings.paymentFailed);
          return;
        }
      }
      const completed = await api.complete(token);
      if (!completed.ok) {
        setAlert(completed.failure.status === 0 ? strings.networkError : strings.genericError);
        return;
      }
      const c = completed.value;
      if (c.status === 'failed') {
        setAlert(c.message ?? strings.paymentFailed);
        return;
      }
      finish(
        token,
        c.next,
        c.status === 'processing' ? strings.processing : c.success_message,
        c.order_number,
        c.bank_transfer,
      );
    } finally {
      setBusy(false);
    }
  };

  const countries = useMemo(() => countryOptions(locale), [locale]);

  if (done !== null) {
    return (
      <div class="ac-root">
        <div class="af-success" role="status">
          <div>{done.message}</div>
          {done.order !== null ? (
            <div class="ac-muted">{fill(strings.orderNumber, { number: done.order })}</div>
          ) : null}
        </div>
        {done.bank !== null ? (
          <BankDetails details={done.bank} strings={strings} locale={locale} />
        ) : null}
      </div>
    );
  }

  const bumpsAt = (position: PublicBump['position']) =>
    config.bumps
      .filter((b) => b.position === position)
      .map((b) => (
        <BumpBox
          key={b.id}
          bump={b}
          money={money}
          strings={strings}
          checked={selection.bumps.includes(b.id)}
          onToggle={(on) =>
            setSelection((prev) => ({
              ...prev,
              bumps: on ? [...prev.bumps, b.id] : prev.bumps.filter((id) => id !== b.id),
            }))
          }
        />
      ));

  const c = config.contact;
  const input = (
    key: keyof Buyer,
    label: string,
    mode: ContactFieldMode,
    type: 'text' | 'email' | 'tel' = 'text',
    autoComplete = 'on',
  ) =>
    mode === 'hidden' ? null : (
      <FormInput
        id={`ac-${key}`}
        label={modeLabel(mode, label)}
        value={buyer[key]}
        error={errors[key]}
        type={type}
        required={mode === 'required'}
        autoComplete={autoComplete}
        onInput={(value) => setBuyerField(key, value)}
      />
    );
  const billingFields: Array<[keyof BillingProfile, string, boolean?]> = [];
  if (billing.customer_type === 'business') {
    billingFields.push(['company_name', strings.billingCompany]);
    if (buyer.address_country === 'IT')
      billingFields.push(
        ['vat_number', strings.billingVatNumber],
        ['tax_code', strings.billingTaxCode, false],
      );
    else if (isEuropeanUnionCountry(buyer.address_country))
      billingFields.push(['vat_number', strings.billingVatNumber]);
    else billingFields.push(['fiscal_id', strings.billingFiscalId]);
  } else if (buyer.address_country === 'IT') {
    billingFields.push(['tax_code', strings.billingTaxCode]);
  }

  const buttonLabel =
    config.settings.button_label !== ''
      ? config.settings.button_label
      : intentMode === 'setup'
        ? strings.start
        : method === 'bank_transfer'
          ? fill(strings.placeOrder, { amount: money(quote.total_minor) })
          : fill(strings.pay, { amount: money(quote.total_minor) });
  const methods: Array<[Method, string]> = [
    ...(config.payments.card ? ([['card', strings.methodCard]] as Array<[Method, string]>) : []),
    ...(bankOffered
      ? ([['bank_transfer', strings.methodBankTransfer]] as Array<[Method, string]>)
      : []),
  ];

  // With the option off the step wrappers disappear: same markup as the one-step checkout.
  const stepBox = (n: 1 | 2, children: ComponentChildren) =>
    twoStep ? (
      <div class={step === n ? 'ac-step' : 'ac-step ac-step-hidden'}>{children}</div>
    ) : (
      children
    );
  const recapText = [`${buyer.given_name} ${buyer.family_name}`.trim(), buyer.email.trim()]
    .filter((v) => v !== '')
    .join(' · ');

  return (
    <div class="ac-root">
      <form class="ac-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <div class="ac-main">
          {config.settings.heading !== '' ? (
            <h2 class="ac-heading">{config.settings.heading}</h2>
          ) : null}
          {preview ? <div class="af-notice">{strings.previewNotice}</div> : null}
          {stepBox(
            1,
            <>
              <Items
                config={config}
                selection={selection}
                setSelection={setSelection}
                money={money}
                strings={strings}
              />
              {twoStep ? null : bumpsAt('below_items')}
              <section class="ac-section">
                <div class="ac-section-title">{strings.contactTitle}</div>
                {input('email', strings.email, 'required', 'email', 'email')}
                {c.name !== 'hidden' ? (
                  <div class="ac-row">
                    {input('given_name', strings.firstName, c.name, 'text', 'given-name')}
                    {input('family_name', strings.lastName, c.name, 'text', 'family-name')}
                  </div>
                ) : null}
                {input('phone', strings.phone, c.phone, 'tel', 'tel')}
                {input('company_name', strings.company, c.company, 'text', 'organization')}
                {c.address !== 'hidden' ? (
                  <>
                    <AddressLine
                      api={api}
                      config={config}
                      locale={locale}
                      preview={preview}
                      label={modeLabel(c.address, strings.addressLine1)}
                      value={buyer.address_line1}
                      country={buyer.address_country}
                      error={errors['address_line1']}
                      onInput={(v) => setBuyerField('address_line1', v)}
                      onPick={(s) => {
                        const line1 =
                          s.street_number !== null && !s.line1.includes(s.street_number)
                            ? `${s.line1}, ${s.street_number}`
                            : s.line1;
                        const country = s.country_code ?? buyer.address_country;
                        if (country !== buyer.address_country)
                          setBilling(initialBilling(country));
                        setBuyer((prev) => ({
                          ...prev,
                          address_line1: line1,
                          address_city: s.locality ?? prev.address_city,
                          address_region: s.region ?? prev.address_region,
                          address_postal_code: s.postal_code ?? prev.address_postal_code,
                          address_country: country,
                        }));
                        setErrors((prev) =>
                          country === buyer.address_country
                            ? {}
                            : Object.fromEntries(
                                Object.entries(prev).filter(([key]) => !key.startsWith('billing_')),
                              ),
                        );
                      }}
                    />
                    {input(
                      'address_line2',
                      strings.addressLine2,
                      'optional',
                      'text',
                      'address-line2',
                    )}
                    <div class="ac-row">
                      {input(
                        'address_postal_code',
                        strings.postalCode,
                        c.address,
                        'text',
                        'postal-code',
                      )}
                      {input('address_city', strings.city, c.address, 'text', 'address-level2')}
                    </div>
                    <div class="ac-row">
                      {input(
                        'address_region',
                        strings.region,
                        'optional',
                        'text',
                        'address-level1',
                      )}
                      <div
                        class={`af-field${errors['address_country'] !== undefined ? ' af-invalid' : ''}`}
                        data-af-invalid={errors['address_country'] === undefined ? undefined : ''}
                      >
                        <label class="af-label" for="ac-address_country">
                          {modeLabel(c.address, strings.country)}
                        </label>
                        <select
                          id="ac-address_country"
                          class="af-select"
                          autoComplete="country"
                          value={buyer.address_country}
                          onChange={(e) =>
                            setBuyerField('address_country', (e.target as HTMLSelectElement).value)
                          }
                        >
                          {c.address === 'required' ? null : <option value="">—</option>}
                          {countries.map((o) => (
                            <option key={o.code} value={o.code}>
                              {o.name}
                            </option>
                          ))}
                        </select>
                        {errors['address_country'] !== undefined ? (
                          <div class="af-error">{errors['address_country']}</div>
                        ) : null}
                      </div>
                    </div>
                  </>
                ) : null}
              </section>
              {config.settings.billing_enabled ? (
                <section class="ac-section">
                  <div class="ac-section-title">{strings.billingTitle}</div>
                  <div class="ac-methods" role="radiogroup" aria-label={strings.billingTitle}>
                    {(['private', 'business'] as const).map((type) => (
                      <label
                        key={type}
                        class={`ac-item${billing.customer_type === type ? ' ac-item-on' : ''}`}
                      >
                        <input
                          type="radio"
                          name="ac-billing-type"
                          checked={billing.customer_type === type}
                          onChange={() =>
                            setBilling({
                              ...initialBilling(buyer.address_country),
                              customer_type: type,
                            })
                          }
                        />
                        <span class="ac-item-name">
                          {type === 'private' ? strings.billingPrivate : strings.billingBusiness}
                        </span>
                      </label>
                    ))}
                  </div>
                  {billingFields.map(([field, label, required]) => (
                    <FormInput
                      key={field}
                      id={`ac-billing-${field}`}
                      label={required === false ? label : `${label} *`}
                      value={billing[field]}
                      error={errors[`billing_${field}`]}
                      required={required}
                      type={field === 'pec' ? 'email' : 'text'}
                      onInput={(value) => setBillingField(field, value)}
                    />
                  ))}
                  {billing.customer_type === 'business' &&
                  buyer.address_country !== 'IT' &&
                  isEuropeanUnionCountry(buyer.address_country) ? (
                    <div class="af-field">
                      <label class="af-label" for="ac-billing-vat_country">
                        {strings.billingVatCountry} *
                      </label>
                      <select
                        id="ac-billing-vat_country"
                        class="af-select"
                        required
                        value={billing.vat_country}
                        onChange={(event) =>
                          setBillingField(
                            'vat_country',
                            (event.target as HTMLSelectElement).value,
                          )
                        }
                      >
                        {countries
                          .filter((country) => EU_COUNTRIES.has(country.code))
                          .map((country) => (
                            <option key={country.code} value={country.code}>
                              {country.name}
                            </option>
                          ))}
                      </select>
                      {errors['billing_vat_country'] !== undefined ? (
                        <div class="af-error">{errors['billing_vat_country']}</div>
                      ) : null}
                    </div>
                  ) : null}
                  {billing.customer_type === 'business' && buyer.address_country === 'IT' ? (
                    <>
                      <div class="af-field">
                        <label class="af-label" for="ac-billing-delivery">
                          {strings.billingDelivery} *
                        </label>
                        <select
                          id="ac-billing-delivery"
                          class="af-select"
                          required
                          value={billing.delivery_method}
                          onChange={(event) => {
                            const target = event.target as HTMLSelectElement;
                            setBilling((prev) => ({
                              ...prev,
                              delivery_method: target.value as 'pec' | 'sdi',
                            }));
                          }}
                        >
                          <option value="sdi">{strings.billingSdi}</option>
                          <option value="pec">{strings.billingPec}</option>
                        </select>
                      </div>
                      <FormInput
                        id={`ac-billing-${billing.delivery_method === 'pec' ? 'pec' : 'sdi_code'}`}
                        label={`${billing.delivery_method === 'pec' ? strings.billingPec : strings.billingSdi} *`}
                        value={billing.delivery_method === 'pec' ? billing.pec : billing.sdi_code}
                        error={
                          billing.delivery_method === 'pec'
                            ? errors['billing_pec']
                            : errors['billing_sdi_code']
                        }
                        type={billing.delivery_method === 'pec' ? 'email' : 'text'}
                        onInput={(value) =>
                          setBillingField(
                            billing.delivery_method === 'pec' ? 'pec' : 'sdi_code',
                            value,
                          )
                        }
                      />
                    </>
                  ) : null}
                </section>
              ) : null}
              {config.fields.length > 0 ? (
                <section class="ac-section">
                  <div class="ac-section-title">{strings.detailsTitle}</div>
                  <div class="af-form">
                    {config.fields.map((field) =>
                      visible.has(field.key) ? (
                        <FieldRow
                          key={field.id}
                          field={field}
                          value={values[field.key]}
                          error={errors[field.key]}
                          strings={fieldStrings}
                          onChange={(value) => setValue(field.key, value)}
                        />
                      ) : null,
                    )}
                  </div>
                </section>
              ) : null}
              {twoStep ? (
                <div class="af-actions">
                  <button type="submit" class="af-button" disabled={busy}>
                    {config.settings.continue_label !== ''
                      ? config.settings.continue_label
                      : strings.stepContinue}
                  </button>
                </div>
              ) : null}
            </>,
          )}
          {stepBox(
            2,
            <>
              {twoStep ? (
                <>
                  <ol class="ac-steps">
                    <li>
                      <button type="button" class="ac-steps-link" onClick={() => goToStep(1)}>
                        1 · {strings.contactTitle}
                      </button>
                    </li>
                    <li class="is-active" aria-current="step">
                      2 · {strings.paymentTitle}
                    </li>
                  </ol>
                  <div class="ac-contact-recap">
                    {recapText !== '' ? <span class="ac-muted">{recapText}</span> : null}
                    <button type="button" class="ac-link ac-step-back" onClick={() => goToStep(1)}>
                      {strings.stepBack}
                    </button>
                  </div>
                  {bumpsAt('below_items')}
                </>
              ) : null}
              {bumpsAt('above_payment')}
              <section
                class="ac-section"
                style={intentMode === 'none' ? 'display:none' : undefined}
              >
                <div class="ac-section-title">{strings.paymentTitle}</div>
                {methods.length > 1 ? (
                  <div class="ac-methods" role="radiogroup">
                    {methods.map(([key, label]) => (
                      <label key={key} class={`ac-item${method === key ? ' ac-item-on' : ''}`}>
                        <input
                          type="radio"
                          name="ac-method"
                          checked={method === key}
                          onChange={() => setChosen(key)}
                        />
                        <span class="ac-item-name">{label}</span>
                      </label>
                    ))}
                  </div>
                ) : null}
                {needsStripe && config.stripe_publishable_key === null && !preview ? (
                  <div class="af-alert">{strings.stripeMissing}</div>
                ) : null}
                {preview ? <div class="af-notice">{strings.previewNotice}</div> : null}
                {method === 'bank_transfer' ? (
                  <div class="ac-muted">{strings.bankTransferNote}</div>
                ) : null}
                {method === 'card' && redirectCard ? (
                  <div class="ac-muted">{strings.redirectNote}</div>
                ) : null}
                <div class="ac-payment" style={elementMode === 'none' ? 'display:none' : undefined}>
                  <slot name={PAYMENT_SLOT} />
                </div>
              </section>
              {bumpsAt('below_payment')}
              {config.settings.terms_url !== '' ? (
                <div
                  class={`af-field${errors['terms_accepted'] !== undefined ? ' af-invalid' : ''}`}
                >
                  <label class="af-choice">
                    <input
                      type="checkbox"
                      checked={terms}
                      onChange={(e) => setTerms((e.target as HTMLInputElement).checked)}
                    />
                    <span>
                      <a href={config.settings.terms_url} target="_blank" rel="noopener noreferrer">
                        {config.settings.terms_label || strings.terms}
                      </a>
                    </span>
                  </label>
                </div>
              ) : null}
            </>,
          )}
          <input
            ref={hp}
            type="text"
            class="af-hp"
            tabIndex={-1}
            autoComplete="off"
            // Meaningless name: "company_website" was filled by browser autofill.
            name="af_hp_x"
            aria-hidden="true"
          />
          {alert !== '' ? (
            <div class="af-alert" role="alert">
              {alert}
            </div>
          ) : null}
          {stepBox(
            2,
            <div class="af-actions">
              <button
                type="submit"
                class="af-button"
                disabled={busy || (elementMode !== 'none' && !stripeReady && !preview)}
              >
                {busy ? strings.paying : buttonLabel}
              </button>
            </div>,
          )}
        </div>
        <Summary
          quote={quote}
          strings={strings}
          money={money}
          promoEnabled={config.settings.promo_codes}
          promoInput={promoInput}
          setPromoInput={setPromoInput}
          applied={promoCode}
          apply={(code) => setPromoCode(code.trim())}
        />
      </form>
    </div>
  );
}

function Items({
  config,
  selection,
  setSelection,
  money,
  strings,
}: {
  config: PublicCheckoutConfig;
  selection: Selection;
  setSelection: (fn: (prev: Selection) => Selection) => void;
  money: (minor: number) => string;
  strings: CheckoutStrings;
}) {
  const pickOne = config.settings.item_selection === 'one';
  const pickAny = config.settings.item_selection === 'any';
  const price = (item: PublicCheckoutItem) => {
    const base = money(item.unit_price_minor);
    if (item.recurring === null) return base;
    return `${base} ${everyLabel(strings, item.recurring.interval, item.recurring.interval_count)}`;
  };
  return (
    <section class="ac-section">
      {pickOne && config.items.length > 1 ? (
        <div class="ac-section-title">{strings.chooseOne}</div>
      ) : null}
      {pickAny ? <div class="ac-section-title">{strings.chooseAny}</div> : null}
      <div class="ac-items" role={pickOne ? 'radiogroup' : undefined}>
        {config.items.map((item) => {
          const on = selection.items.includes(item.id);
          const body = (
            <>
              {pickOne ? (
                <input
                  type="radio"
                  name="ac-item"
                  checked={on}
                  onChange={() => setSelection((prev) => ({ ...prev, items: [item.id] }))}
                />
              ) : pickAny ? (
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => {
                    const checked = (e.target as HTMLInputElement).checked;
                    setSelection((prev) => ({
                      ...prev,
                      items: checked
                        ? config.items
                            .map((i) => i.id)
                            .filter((id) => id === item.id || prev.items.includes(id))
                        : prev.items.filter((id) => id !== item.id),
                    }));
                  }}
                />
              ) : null}
              {item.image_url !== '' ? (
                <img class="ac-thumb" src={item.image_url} alt="" loading="lazy" />
              ) : null}
              <div class="ac-item-body">
                <span class="ac-item-name">{item.name}</span>
                {item.description !== '' ? (
                  <span class="ac-item-desc">{item.description}</span>
                ) : null}
                {item.recurring !== null && item.recurring.trial_days > 0 ? (
                  <span class="ac-ok">{fill(strings.trial, { n: item.recurring.trial_days })}</span>
                ) : null}
                {item.recurring !== null && item.recurring.setup_fee_minor > 0 ? (
                  <span class="ac-muted">
                    {strings.setupFee}: {money(item.recurring.setup_fee_minor)}
                  </span>
                ) : null}
              </div>
              {config.settings.allow_quantity && on ? (
                <input
                  class="ac-qty"
                  type="number"
                  min={1}
                  max={999}
                  aria-label={strings.quantity}
                  value={selection.quantities[item.id] ?? item.quantity}
                  onClick={(e) => e.stopPropagation()}
                  onInput={(e) => {
                    const n = Math.max(
                      1,
                      Math.min(999, Math.round(Number((e.target as HTMLInputElement).value) || 1)),
                    );
                    setSelection((prev) => ({
                      ...prev,
                      quantities: { ...prev.quantities, [item.id]: n },
                    }));
                  }}
                />
              ) : null}
              <span class="ac-price">{price(item)}</span>
            </>
          );
          return pickOne || pickAny ? (
            <label key={item.id} class={`ac-item${on ? ' ac-item-on' : ''}`}>
              {body}
            </label>
          ) : (
            <div key={item.id} class="ac-item">
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function BumpBox({
  bump,
  money,
  strings,
  checked,
  onToggle,
}: {
  bump: PublicBump;
  money: (minor: number) => string;
  strings: CheckoutStrings;
  checked: boolean;
  onToggle: (on: boolean) => void;
}) {
  const box = (
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onToggle((e.target as HTMLInputElement).checked)}
    />
  );
  const price = (
    <span class="ac-price">
      {bump.regular_price_minor !== null ? (
        <span class="ac-strike">{money(bump.regular_price_minor * bump.quantity)}</span>
      ) : null}
      {money(bump.unit_price_minor * bump.quantity)}
    </span>
  );
  const body = (
    <div class="ac-bump-body">
      {bump.image_url !== '' ? (
        <img class="ac-thumb" src={bump.image_url} alt="" loading="lazy" />
      ) : null}
      <div class="ac-item-body">
        {bump.skin === 'ribbon' ? null : (
          <span class="ac-bump-title">{bump.title || strings.bumpAdd}</span>
        )}
        {bump.description !== '' ? <span class="ac-item-desc">{bump.description}</span> : null}
      </div>
      {price}
    </div>
  );
  const style = bump.color !== '' ? `--ac-bump:${bump.color}` : undefined;
  if (bump.skin === 'ribbon') {
    return (
      <label class="ac-bump ac-bump-ribbon" style={style}>
        <span class="ac-ribbon">
          {box}
          {bump.title || strings.bumpAdd}
        </span>
        {body}
      </label>
    );
  }
  return (
    <label class={`ac-bump ac-bump-${bump.skin}`} style={style}>
      {box}
      {body}
    </label>
  );
}

function AddressLine({
  api,
  config,
  locale,
  preview,
  label,
  value,
  country,
  error,
  onInput,
  onPick,
}: {
  api: CheckoutApi;
  config: PublicCheckoutConfig;
  locale: CheckoutLocale;
  preview: boolean;
  label: string;
  value: string;
  country: string;
  error: string | undefined;
  onInput: (value: string) => void;
  onPick: (s: AddressSuggestion) => void;
}) {
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [attribution, setAttribution] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const typed = useRef(false);
  const enabled = config.contact.address_autocomplete && !preview;

  useEffect(() => {
    if (!enabled || !typed.current || value.trim().length < 4) {
      setSuggestions([]);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void api.address(config.id, value.trim(), country, locale).then((result) => {
        if (result.ok) {
          setSuggestions(result.value.data.slice(0, 5));
          setAttribution(result.value.attribution ?? null);
          setOpen(true);
        }
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [value, country]);

  const list = useMemo(() => (open ? suggestions : []), [open, suggestions]);
  return (
    <div
      class={`af-field ac-suggest${error !== undefined ? ' af-invalid' : ''}`}
      data-af-invalid={error === undefined ? undefined : ''}
    >
      <label class="af-label" for="ac-address_line1">
        {label}
      </label>
      <input
        id="ac-address_line1"
        class="af-input"
        autoComplete={enabled ? 'off' : 'address-line1'}
        value={value}
        onInput={(e) => {
          typed.current = true;
          onInput((e.target as HTMLInputElement).value);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
      />
      {list.length > 0 ? (
        <ul class="ac-suggest-list" role="listbox">
          {list.map((s, i) => (
            <li key={`${s.label}-${String(i)}`}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  typed.current = false;
                  setOpen(false);
                  onPick(s);
                }}
              >
                {s.label}
              </button>
            </li>
          ))}
          {attribution !== null ? <li class="ac-suggest-attribution">{attribution}</li> : null}
        </ul>
      ) : null}
      {error !== undefined ? <div class="af-error">{error}</div> : null}
    </div>
  );
}

function Summary({
  quote,
  strings,
  money,
  promoEnabled,
  promoInput,
  setPromoInput,
  applied,
  apply,
}: {
  quote: Quote;
  strings: CheckoutStrings;
  money: (minor: number) => string;
  promoEnabled: boolean;
  promoInput: string;
  setPromoInput: (value: string) => void;
  applied: string;
  apply: (code: string) => void;
}) {
  const r = quote.recurring;
  const automatic = quote.discounts;
  const promoDiscount =
    quote.discount_minor - automatic.reduce((sum, d) => sum + d.amount_minor, 0);
  return (
    <aside class="ac-summary">
      <div class="ac-section-title">{strings.summaryTitle}</div>
      {quote.lines.map((line, i) => (
        <div class="ac-line" key={`${line.name}-${String(i)}`}>
          <span>
            {line.kind === 'setup_fee' ? `${strings.setupFee} · ${line.name}` : line.name}
            {line.quantity > 1 ? ` × ${String(line.quantity)}` : ''}
          </span>
          <span>
            {line.kind === 'trial'
              ? fill(strings.trial, { n: r?.trial_days ?? 0 })
              : money(line.subtotal_minor)}
          </span>
        </div>
      ))}
      {automatic.map((d, i) => (
        <div class="ac-line ac-ok" key={`auto-${String(i)}`}>
          <span>{d.label}</span>
          <span>−{money(d.amount_minor)}</span>
        </div>
      ))}
      {promoDiscount > 0 ? (
        <div class="ac-line ac-ok">
          <span>{strings.discount}</span>
          <span>−{money(promoDiscount)}</span>
        </div>
      ) : null}
      {quote.prices_include_vat ? (
        <div class="ac-muted">{strings.taxIncludedHint}</div>
      ) : quote.tax_minor > 0 ? (
        <div class="ac-line">
          <span>{strings.tax}</span>
          <span>{money(quote.tax_minor)}</span>
        </div>
      ) : null}
      <div class="ac-line ac-total">
        <span>{r !== null ? strings.dueToday : strings.total}</span>
        <span>{money(quote.total_minor)}</span>
      </div>
      {r !== null ? (
        <div class="ac-muted">
          {fill(strings.then, {
            amount: money(r.discounted_amount_minor ?? r.amount_minor),
            every: everyLabel(strings, r.interval, r.interval_count),
          })}
          {r.discounted_amount_minor !== null && r.discounted_periods !== null ? (
            <div>
              {fill(strings.discountedRenewals, {
                amount: money(r.discounted_amount_minor),
                n: r.discounted_periods,
              })}
            </div>
          ) : null}
          {r.discounted_amount_minor !== null && r.discounted_periods === null ? (
            <div>{strings.discountedForever}</div>
          ) : null}
        </div>
      ) : null}
      {promoEnabled ? (
        applied !== '' && quote.promo?.applied === true ? (
          <div class="ac-line">
            <span class="ac-ok">{fill(strings.promoApplied, { code: quote.promo.code })}</span>
            <button
              type="button"
              class="ac-link"
              onClick={() => {
                setPromoInput('');
                apply('');
              }}
            >
              {strings.promoRemove}
            </button>
          </div>
        ) : (
          <>
            <div class="ac-promo">
              <input
                class="af-input"
                placeholder={strings.promoPlaceholder}
                value={promoInput}
                maxLength={64}
                onInput={(e) => setPromoInput((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    apply(promoInput);
                  }
                }}
              />
              <button type="button" class="ac-small-button" onClick={() => apply(promoInput)}>
                {strings.promoApply}
              </button>
            </div>
            {quote.promo !== null && !quote.promo.applied && quote.promo.message !== null ? (
              <div class="ac-warn">{quote.promo.message}</div>
            ) : null}
          </>
        )
      ) : null}
    </aside>
  );
}
