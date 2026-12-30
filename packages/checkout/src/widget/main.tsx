import {
  mountEach,
  scriptOrigin,
  shadowBox,
  showMessage,
  startScanning,
} from '@amable/forms/widget/embed';
import { render } from 'preact';
import type { WidgetStrings } from '@amable/forms/strings';
import type { CheckoutAvailability, PublicCheckoutConfig } from '../public';
import type { CheckoutStyle } from '../schema';
import { resolvePublicLocale } from '@amable/i18n/locale';
import type { CheckoutStrings } from '../strings';
import { CHECKOUT_BOOTSTRAP_MESSAGES } from './bootstrap-strings';
import { CheckoutApi } from './api';
import { Checkout } from './Checkout';
import { sessionTokenFromUrl, storedToken } from './nav';
import { Offer } from './Offer';
import { buildCheckoutStyles, PAYMENT_SLOT } from './styles';

/**
 * Embed entry (`/checkout.js`): mounts every
 * `<div data-amable-checkout="<id>" data-amable-tenant="<slug>">` and every
 * post-purchase offer block `<div data-amable-offer data-amable-tenant="<slug>">`
 * (session token from `?amb_cs=`) in its own shadow root, now and when added
 * later. Talks to the origin the script was loaded from.
 * `window.amableCheckout.mount` renders an in-memory configuration (builder preview).
 */

const DEFAULT_STYLE: CheckoutStyle = {
  primary_color: '#4f46e5',
  text_color: '#111827',
  background_color: 'transparent',
  input_background: '#ffffff',
  border_color: '#d1d5db',
  button_text_color: '#ffffff',
  radius: '8px',
  font_family: 'system-ui, -apple-system, Segoe UI, sans-serif',
  font_size: '15px',
  gap: '14px',
  max_width: '560px',
  custom_css: '',
  layout: 'one_column',
  summary_background: '#f9fafb',
};

const API_BASE = scriptOrigin();

function container(el: HTMLElement, style: CheckoutStyle): HTMLElement {
  const box = shadowBox(el, buildCheckoutStyles(style), 'data-ac-container');
  el.shadowRoot?.querySelector('[role="status"]')?.remove();
  if (el.offsetWidth > 0 && el.offsetWidth < 720) box.className = 'ac-narrow';
  return box;
}

function paymentHostOf(el: HTMLElement): HTMLElement {
  let node = el.querySelector<HTMLElement>(`:scope > [slot="${PAYMENT_SLOT}"]`);
  if (node === null) {
    node = document.createElement('div');
    node.setAttribute('slot', PAYMENT_SLOT);
    el.appendChild(node);
  }
  return node;
}

function showLoading(el: HTMLElement, text: string): void {
  const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
  root.innerHTML = '';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.textContent = text;
  status.style.cssText =
    'font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#374151;font-size:14px';
  root.appendChild(status);
}

export function mount(
  el: HTMLElement,
  config: PublicCheckoutConfig,
  options: {
    preview?: boolean;
    strings: CheckoutStrings;
    fieldStrings: WidgetStrings;
    /** Token of the private test link. */
    test?: string;
    availability?: CheckoutAvailability | null;
  },
): void {
  const locale = resolvePublicLocale(config.settings.locale, navigator.languages);
  render(
    <Checkout
      key={config.id}
      config={config}
      api={new CheckoutApi(API_BASE, config.tenant, options.test)}
      strings={options.strings}
      fieldStrings={options.fieldStrings}
      locale={locale}
      host={el}
      paymentHost={paymentHostOf(el)}
      preview={options.preview === true}
      availability={options.availability ?? null}
    />,
    container(el, config.style),
  );
}

async function load(el: HTMLElement): Promise<void> {
  const browserLocale = resolvePublicLocale('auto', navigator.languages);
  showLoading(el, CHECKOUT_BOOTSTRAP_MESSAGES[browserLocale].loading);
  const id = el.getAttribute('data-amable-checkout') ?? '';
  const tenant = el.getAttribute('data-amable-tenant') ?? '';
  if (id === '' || tenant === '') {
    showMessage(el, CHECKOUT_BOOTSTRAP_MESSAGES[browserLocale].loadError);
    return;
  }
  const test = el.getAttribute('data-amable-test') ?? '';
  const api = new CheckoutApi(API_BASE, tenant, test);
  const result = await api.config(id);
  if (!result.ok) {
    const messages = CHECKOUT_BOOTSTRAP_MESSAGES[browserLocale];
    showMessage(el, result.failure.status === 404 ? messages.notFound : messages.loadError);
    return;
  }
  const locale = resolvePublicLocale(result.value.settings.locale, navigator.languages);
  showLoading(el, CHECKOUT_BOOTSTRAP_MESSAGES[locale].loading);
  const [stringResult, availability] = await Promise.all([
    api.strings(locale),
    result.value.live ? api.availability(id, storedToken(id)) : null,
  ]);
  if (!stringResult.ok) {
    showMessage(el, CHECKOUT_BOOTSTRAP_MESSAGES[locale].loadError);
    return;
  }
  mount(el, result.value, {
    strings: stringResult.value.checkout,
    fieldStrings: stringResult.value.forms,
    test,
    availability: availability?.ok === true ? availability.value : null,
  });
}

async function mountOffer(el: HTMLElement): Promise<void> {
  const tenant = el.getAttribute('data-amable-tenant') ?? '';
  const locale = resolvePublicLocale(
    el.getAttribute('data-amable-locale') ?? 'auto',
    navigator.languages,
  );
  showLoading(el, CHECKOUT_BOOTSTRAP_MESSAGES[locale].loading);
  const color = el.getAttribute('data-amable-color') ?? '';
  const style: CheckoutStyle = /^#[0-9a-f]{3,8}$/i.test(color)
    ? { ...DEFAULT_STYLE, primary_color: color }
    : DEFAULT_STYLE;
  if (tenant === '') {
    showMessage(el, CHECKOUT_BOOTSTRAP_MESSAGES[locale].loadError);
    return;
  }
  const api = new CheckoutApi(API_BASE, tenant);
  const stringResult = await api.strings(locale);
  if (!stringResult.ok) {
    showMessage(el, CHECKOUT_BOOTSTRAP_MESSAGES[locale].loadError);
    return;
  }
  render(
    <Offer
      api={api}
      token={sessionTokenFromUrl()}
      strings={stringResult.value.checkout}
      locale={locale}
      buttonsOnly={el.hasAttribute('data-amable-buttons-only')}
      acceptLabel={el.getAttribute('data-amable-accept-label') ?? ''}
      declineLabel={el.getAttribute('data-amable-decline-label') ?? ''}
      preview={el.hasAttribute('data-amable-preview')}
    />,
    container(el, style),
  );
}

function scan(): void {
  mountEach('[data-amable-checkout]', (el) => void load(el));
  mountEach('[data-amable-offer]', mountOffer);
}

declare global {
  interface Window {
    amableCheckout?: { mount: typeof mount; scan: typeof scan };
  }
}

if (window.amableCheckout === undefined) {
  window.amableCheckout = { mount, scan };
  startScanning(scan);
}
