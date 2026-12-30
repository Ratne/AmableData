import { mountEach, scriptOrigin, shadowBox, startScanning } from '@amable/forms/widget/embed';
import { resolvePublicLocale } from '@amable/i18n/locale';
import { render } from 'preact';
import { SUMMARY_PARAM } from '../gateway';
import type { CheckoutLocale } from '../strings';
import { CheckoutApi } from './api';
import { BankDetails } from './BankDetails';
import { seatsText } from './format';
import { Purchase } from './Purchase';
import { bankStyles, purchaseStyles } from './styles';

/**
 * Landing blocks of a checkout (`/checkout-live.js`), lighter than the checkout:
 * - `<span data-amable-seats="<checkout id>" data-amable-item="<option id>">`:
 *   seats left of an option, in the style of the page around it;
 * - `<div data-amable-purchase>`: what was just bought, on the thank-you page
 *   (`?amb_order=`).
 */

const API_BASE = scriptOrigin();
const POLL_MS = 30_000;

const attr = (el: HTMLElement, name: string): string =>
  el.getAttribute(`data-amable-${name}`) ?? '';

function apiOf(el: HTMLElement): CheckoutApi {
  return new CheckoutApi(API_BASE, attr(el, 'tenant'));
}

function pageLocale(el: HTMLElement): CheckoutLocale {
  const chosen = attr(el, 'locale') || document.documentElement.lang.slice(0, 2);
  return resolvePublicLocale(chosen || 'auto', navigator.languages);
}

/** Calls `run` now and every half minute, only while the page is looked at. */
function repeat(run: () => Promise<void>): void {
  const again = () =>
    window.setTimeout(
      () => (document.hidden ? again() : void run().finally(again)),
      POLL_MS + Math.random() * 2000,
    );
  void run().finally(again);
}

function mountSeats(el: HTMLElement): void {
  const api = apiOf(el);
  const below = Number(attr(el, 'below')) || Infinity;
  repeat(async () => {
    const result = await api.availability(attr(el, 'seats'));
    if (!result.ok) return;
    const id = attr(el, 'item');
    const item = result.value.items.find((i) => id === '' || i.id === id);
    const soldOut = item?.state === 'sold_out';
    const left = item?.state === 'after' ? null : (item?.left ?? null);
    const shown = soldOut || (left !== null && left <= below);
    if (shown) {
      const custom = soldOut ? attr(el, 'sold-out-text') : attr(el, 'text');
      let text = custom.replaceAll('{n}', String(left ?? 0));
      if (text === '') {
        const strings = await api.strings(pageLocale(el));
        if (!strings.ok) return;
        text = soldOut
          ? strings.value.checkout.soldOut
          : seatsText(strings.value.checkout, left ?? 0);
      }
      el.textContent = text;
      el.setAttribute('data-state', soldOut ? 'sold_out' : 'open');
    }
    el.hidden = !shown;
  });
}

const PURCHASE_KEY = 'amb_order';

/** The token leaves the address (shared links, analytics) and stays in this tab for a reload. */
function takePurchaseToken(): string {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get(SUMMARY_PARAM) ?? '';
  try {
    if (fromUrl === '') return sessionStorage.getItem(PURCHASE_KEY) ?? '';
    sessionStorage.setItem(PURCHASE_KEY, fromUrl);
  } catch {
    // Storage disabled: a reload must find the token in the address.
    return fromUrl;
  }
  url.searchParams.delete(SUMMARY_PARAM);
  history.replaceState(history.state, '', url);
  return fromUrl;
}

let purchaseToken: string | null = null;

/** Neutral on any page: colour and font are the ones around the block. */
const BOX = {
  border_color: 'rgba(128,128,128,.35)',
  radius: '10px',
  summary_background: 'transparent',
};
const STYLES = `${purchaseStyles(BOX)}
${bankStyles(BOX)}
.ac-link { all: unset; cursor: pointer; font-size: .85em; font-weight: 600; text-decoration: underline; }
.ac-link:focus-visible { outline: 2px solid; }
.ac-muted { font-size: .9em; opacity: .75; }`;

/** A payment still in progress is read again, a few times. */
const RETRIES = 20;

async function mountPurchase(el: HTMLElement, attempt = 0): Promise<void> {
  purchaseToken ??= takePurchaseToken();
  if (purchaseToken === '') return;
  const api = apiOf(el);
  const result = await api.summary(purchaseToken);
  if (!result.ok) return;
  const summary = result.value;
  const locale = resolvePublicLocale(summary.locale, navigator.languages);
  const strings = await api.strings(locale);
  if (!strings.ok) return;
  const labels = strings.value.checkout;
  render(
    <div class="ac-root">
      <Purchase summary={summary} strings={labels} locale={locale} />
      {summary.bank_transfer !== null ? (
        <BankDetails details={summary.bank_transfer} strings={labels} locale={locale} />
      ) : null}
    </div>,
    shadowBox(el, STYLES, 'data-ac-container'),
  );
  el.hidden = false;
  if (summary.status === 'processing' && attempt < RETRIES)
    window.setTimeout(() => void mountPurchase(el, attempt + 1), 5000);
}

function scan(): void {
  mountEach('[data-amable-seats]', mountSeats);
  mountEach('[data-amable-purchase]', (el) => void mountPurchase(el));
}

startScanning(scan);
