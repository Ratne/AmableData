import { buildStyles as formStyles } from '@amable/forms/widget/styles';
import type { CheckoutStyle } from '../schema';

/**
 * Checkout stylesheet (shadow root): the form widget rules for the fields,
 * plus layout, summary, bump skins and the offer block. `:where()` keeps the
 * custom CSS (appended last by the form rules) in charge.
 */
export function buildCheckoutStyles(s: CheckoutStyle): string {
  const mix = (pct: number) =>
    `color-mix(in srgb, ${s.primary_color} ${String(pct)}%, transparent)`;
  const custom = s.custom_css;
  return `${formStyles({ ...s, custom_css: '' })}
:where(.ac-root) {
  font-family: ${s.font_family}; font-size: ${s.font_size}; color: ${s.text_color};
  background: ${s.background_color}; max-width: ${s.layout === 'two_columns' ? `calc(${s.max_width} * 1.75)` : s.max_width};
  width: 100%; margin: 0 auto; line-height: 1.45;
}
:where(.ac-grid) { display: grid; gap: calc(${s.gap} * 2); grid-template-columns: ${s.layout === 'two_columns' ? 'minmax(0, 3fr) minmax(0, 2fr)' : '1fr'}; align-items: start; }
:where(.ac-narrow .ac-grid) { grid-template-columns: 1fr; }
:where(.ac-main) { display: flex; flex-direction: column; gap: calc(${s.gap} * 1.5); min-width: 0; }
:where(.ac-heading) { font-size: 1.5em; font-weight: 700; margin: 0; }
:where(.ac-step) { display: contents; }
:where(.ac-step-hidden) { display: none; }
:where(.ac-steps) { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; padding: 0 0 10px; list-style: none; border-bottom: 1px solid ${s.border_color}; font-size: .9em; }
:where(.ac-steps li) { opacity: .6; }
:where(.ac-steps li.is-active) { opacity: 1; font-weight: 700; color: ${s.primary_color}; }
:where(.ac-steps-link) { all: unset; cursor: pointer; }
:where(.ac-steps-link:hover) { text-decoration: underline; }
:where(.ac-contact-recap) { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
:where(.ac-section) { display: flex; flex-direction: column; gap: ${s.gap}; }
:where(.ac-items) { display: flex; flex-direction: column; gap: 10px; }
:where(.ac-item) {
  display: flex; gap: 12px; align-items: center; padding: 12px; border: 1px solid ${s.border_color};
  border-radius: ${s.radius}; background: ${s.input_background}; cursor: default;
}
:where(label.ac-item) { cursor: pointer; }
:where(.ac-item-on) { border-color: ${s.primary_color}; box-shadow: 0 0 0 1px ${s.primary_color}; }
:where(.ac-thumb) { width: 52px; height: 52px; object-fit: cover; border-radius: calc(${s.radius} / 1.5); flex: 0 0 auto; }
:where(.ac-item-body) { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
:where(.ac-item-desc, .ac-muted) { font-size: .85em; opacity: .72; }
:where(.ac-price) { font-weight: 600; white-space: nowrap; text-align: right; }
:where(.ac-strike) { text-decoration: line-through; opacity: .55; font-weight: 400; margin-right: 6px; }
:where(.ac-units) { display: block; font-size: .8em; font-weight: 400; opacity: .72; white-space: normal; }
:where(.ac-item-off) { cursor: not-allowed; }
:where(.ac-item-off .ac-thumb, .ac-item-off .ac-item-name, .ac-item-off .ac-item-desc, .ac-item-off .ac-price) { opacity: .5; }
:where(.ac-stepper) { display: inline-flex; align-items: center; border: 1px solid ${s.border_color}; border-radius: ${s.radius}; overflow: hidden; flex: 0 0 auto; }
:where(.ac-stepper button) { all: unset; width: 36px; height: 36px; text-align: center; font-size: 1.15em; cursor: pointer; }
:where(.ac-stepper button:hover) { background: ${mix(10)}; }
:where(.ac-stepper button:focus-visible) { outline: 2px solid ${s.primary_color}; outline-offset: -2px; }
:where(.ac-stepper button:disabled) { opacity: .3; cursor: not-allowed; background: none; }
:where(.ac-qty) { width: 34px; padding: 0; font: inherit; text-align: center; color: inherit; background: none; border: 0; }
:where(.ac-item-qty) { flex-wrap: wrap; }
:where(.ac-item-qty .ac-item-body) { flex: 1 1 170px; }
:where(.ac-item-qty .ac-price) { margin-left: auto; }
:where(.ac-person) { min-width: 0; margin: 0; padding: 14px; border: 1px solid ${s.border_color}; border-radius: ${s.radius}; }
:where(.ac-person legend) { padding: 0 6px; font-weight: 600; }
:where(.ac-closed) { display: flex; flex-direction: column; gap: 10px; padding: 40px 20px; text-align: center; white-space: pre-line; border: 1px solid ${s.border_color}; border-radius: ${s.radius}; background: ${s.input_background}; }
:where(.ac-closed-title) { font-size: 1.25em; font-weight: 700; }
${purchaseStyles(s)}
:where(.ac-row) { display: flex; gap: ${s.gap}; flex-wrap: wrap; }
:where(.ac-row > *) { flex: 1 1 180px; }
:where(.ac-suggest) { position: relative; }
:where(.ac-suggest-list) {
  position: absolute; z-index: 5; left: 0; right: 0; top: 100%; margin: 4px 0 0; padding: 4px; list-style: none;
  background: #fff; color: #111827; border: 1px solid ${s.border_color}; border-radius: ${s.radius};
  box-shadow: 0 8px 24px rgba(0,0,0,.12);
}
:where(.ac-suggest-list button) { all: unset; display: block; width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; cursor: pointer; font-size: .92em; }
:where(.ac-suggest-list button:hover, .ac-suggest-list button:focus) { background: ${mix(10)}; }
:where(.ac-suggest-attribution) { padding: 4px 10px 2px; font-size: .75em; color: #6b7280; text-align: right; }
:where(.ac-bump) { display: flex; gap: 12px; padding: 14px; border-radius: ${s.radius}; cursor: pointer; align-items: flex-start; }
:where(.ac-bump input) { margin-top: 3px; width: 18px; height: 18px; accent-color: var(--ac-bump, ${s.primary_color}); flex: 0 0 auto; }
:where(.ac-bump-title) { font-weight: 700; }
:where(.ac-bump-classic) { border: 1px solid ${s.border_color}; background: ${s.input_background}; }
:where(.ac-bump-highlight) { border: 2px solid var(--ac-bump, #f59e0b); background: color-mix(in srgb, var(--ac-bump, #f59e0b) 12%, #fff); }
:where(.ac-bump-dashed) { border: 2px dashed var(--ac-bump, #dc2626); background: color-mix(in srgb, var(--ac-bump, #dc2626) 6%, #fff); }
:where(.ac-bump-minimal) { padding: 6px 0; }
:where(.ac-bump-ribbon) { flex-direction: column; gap: 0; padding: 0; border: 1px solid var(--ac-bump, ${s.primary_color}); overflow: hidden; }
:where(.ac-bump-ribbon .ac-ribbon) { display: flex; gap: 10px; align-items: center; padding: 10px 14px; background: var(--ac-bump, ${s.primary_color}); color: #fff; font-weight: 700; }
:where(.ac-bump-ribbon .ac-ribbon input) { margin: 0; accent-color: #fff; }
:where(.ac-bump-ribbon .ac-bump-body) { padding: 12px 14px; }
:where(.ac-bump-body) { display: flex; gap: 12px; flex: 1; min-width: 0; }
:where(.ac-summary) {
  background: ${s.summary_background}; border-radius: ${s.radius}; padding: 18px; display: flex; flex-direction: column; gap: 10px;
  position: sticky; top: 16px;
}
:where(.ac-promo) { display: flex; gap: 8px; }
:where(.ac-promo .af-input) { flex: 1; padding: 8px 10px; }
:where(.ac-link) { all: unset; cursor: pointer; color: ${s.primary_color}; font-size: .85em; font-weight: 600; }
:where(.ac-small-button) { border: 1px solid ${s.primary_color}; color: ${s.primary_color}; background: transparent; border-radius: ${s.radius}; padding: 8px 12px; font: inherit; font-weight: 600; cursor: pointer; }
:where(.ac-ok) { color: #15803d; font-size: .85em; }
:where(.ac-warn) { color: #b45309; font-size: .85em; }
:where(.ac-payment) { min-height: 40px; }
:where(.ac-actions) { flex-direction: column; }
:where(.ac-actions .af-button) { flex: none; width: 100%; }
:where(.ac-actions .ac-muted) { text-align: center; }
:where(.ac-offer) { display: flex; flex-direction: column; gap: 14px; text-align: center; align-items: center; padding: 8px; }
:where(.ac-offer-img) { width: 100%; max-width: 420px; max-height: 320px; object-fit: contain; border-radius: ${s.radius}; }
:where(.ac-offer-title) { font-size: 1.4em; font-weight: 800; margin: 0; }
:where(.ac-offer-price) { font-size: 1.6em; font-weight: 800; color: ${s.primary_color}; }
:where(.ac-offer .af-button) { width: 100%; max-width: 420px; font-size: 1.05em; padding: 16px; }
:where(.ac-decline) { all: unset; cursor: pointer; text-decoration: underline; opacity: .7; font-size: .9em; }
:where(.ac-methods) { display: flex; gap: 10px; flex-wrap: wrap; }
:where(.ac-methods .ac-item) { flex: 1 1 160px; }
${bankStyles(s)}
${custom}
`;
}

type BoxStyle = Pick<CheckoutStyle, 'border_color' | 'radius' | 'summary_background'>;

/** Purchase details, also shown by the summary block of a landing page. */
export function purchaseStyles(s: BoxStyle): string {
  return `:where(.ac-section-title) { font-weight: 700; font-size: 1.05em; }
:where(.ac-item-name) { font-weight: 600; }
:where(.ac-line) { display: flex; justify-content: space-between; gap: 12px; font-size: .95em; }
:where(.ac-total) { font-weight: 700; font-size: 1.1em; border-top: 1px solid ${s.border_color}; padding-top: 10px; }
:where(.ac-purchase) { display: flex; flex-direction: column; gap: 12px; margin-top: 16px; text-align: left; }
:where(.ac-purchase-head) { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
:where(.ac-card) { display: flex; flex-direction: column; gap: 10px; padding: 16px; border: 1px solid ${s.border_color}; border-radius: ${s.radius}; background: ${s.summary_background}; }
:where(.ac-value) { font-weight: 600; text-align: right; overflow-wrap: anywhere; min-width: 0; }
:where(.ac-purchase-person) { display: flex; flex-direction: column; gap: 6px; }
:where(.ac-purchase-person + .ac-purchase-person) { border-top: 1px solid ${s.border_color}; padding-top: 10px; }
:where(.ac-status) { padding: 3px 10px; border-radius: 99px; font-size: .85em; font-weight: 600; background: #fef3c7; color: #92400e; }
:where(.ac-status-paid) { background: #dcfce7; color: #166534; }
:where(.ac-status-cancelled, .ac-status-refunded) { background: #e5e7eb; color: #374151; }`;
}

export function bankStyles(s: BoxStyle): string {
  return `:where(.ac-bank) {
  display: flex; flex-direction: column; gap: 8px; text-align: left; padding: 16px; width: 100%; box-sizing: border-box;
  border: 1px solid ${s.border_color}; border-radius: ${s.radius}; background: ${s.summary_background};
}
:where(.ac-purchase + .ac-bank) { margin-top: 12px; }
:where(.ac-bank-value) { font-weight: 600; word-break: break-all; text-align: right; }`;
}

/** The Payment Element lives in the light DOM (Stripe iframes do not support shadow roots), slotted in. */
export const PAYMENT_SLOT = 'amable-payment';
