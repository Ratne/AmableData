/**
 * Active ISO 4217 circulating currencies with their minor-unit exponent
 * (digits after the decimal point: EUR 2, JPY 0, KWD 3). Fund codes (BOV,
 * CHE, CLF, …), precious metals, SDR and test codes (X**) other than the
 * regional currencies are left out: nothing is priced in them.
 * MGA is 0, not ISO's 2: its subunit is a fifth and payments take whole ariary.
 * Withdrawn codes (HRK, SLL, ZWL, ANG, BGN, CUC, …) are not accepted for new data.
 */
export const ISO_4217_CURRENCIES = {
  AED: 2, AFN: 2, ALL: 2, AMD: 2, AOA: 2, ARS: 2, AUD: 2, AWG: 2, AZN: 2,
  BAM: 2, BBD: 2, BDT: 2, BHD: 3, BIF: 0, BMD: 2, BND: 2, BOB: 2, BRL: 2,
  BSD: 2, BTN: 2, BWP: 2, BYN: 2, BZD: 2,
  CAD: 2, CDF: 2, CHF: 2, CLP: 0, CNY: 2, COP: 2, CRC: 2, CUP: 2, CVE: 2, CZK: 2,
  DJF: 0, DKK: 2, DOP: 2, DZD: 2,
  EGP: 2, ERN: 2, ETB: 2, EUR: 2,
  FJD: 2, FKP: 2,
  GBP: 2, GEL: 2, GHS: 2, GIP: 2, GMD: 2, GNF: 0, GTQ: 2, GYD: 2,
  HKD: 2, HNL: 2, HTG: 2, HUF: 2,
  IDR: 2, ILS: 2, INR: 2, IQD: 3, IRR: 2, ISK: 0,
  JMD: 2, JOD: 3, JPY: 0,
  KES: 2, KGS: 2, KHR: 2, KMF: 0, KPW: 2, KRW: 0, KWD: 3, KYD: 2, KZT: 2,
  LAK: 2, LBP: 2, LKR: 2, LRD: 2, LSL: 2, LYD: 3,
  MAD: 2, MDL: 2, MGA: 0, MKD: 2, MMK: 2, MNT: 2, MOP: 2, MRU: 2, MUR: 2,
  MVR: 2, MWK: 2, MXN: 2, MYR: 2, MZN: 2,
  NAD: 2, NGN: 2, NIO: 2, NOK: 2, NPR: 2, NZD: 2,
  OMR: 3,
  PAB: 2, PEN: 2, PGK: 2, PHP: 2, PKR: 2, PLN: 2, PYG: 0,
  QAR: 2,
  RON: 2, RSD: 2, RUB: 2, RWF: 0,
  SAR: 2, SBD: 2, SCR: 2, SDG: 2, SEK: 2, SGD: 2, SHP: 2, SLE: 2, SOS: 2,
  SRD: 2, SSP: 2, STN: 2, SVC: 2, SYP: 2, SZL: 2,
  THB: 2, TJS: 2, TMT: 2, TND: 3, TOP: 2, TRY: 2, TTD: 2, TWD: 2, TZS: 2,
  UAH: 2, UGX: 0, USD: 2, UYU: 2, UZS: 2,
  VED: 2, VES: 2, VND: 0, VUV: 0,
  WST: 2,
  XAF: 0, XCD: 2, XCG: 2, XOF: 0, XPF: 0,
  YER: 2,
  ZAR: 2, ZMW: 2, ZWG: 2,
} as const satisfies Record<string, 0 | 2 | 3>;

export type CurrencyCode = keyof typeof ISO_4217_CURRENCIES;

/** Every accepted code, alphabetical. */
export const CURRENCY_CODES = Object.keys(ISO_4217_CURRENCIES).sort() as CurrencyCode[];

export function isCurrencyCode(code: string): code is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(ISO_4217_CURRENCIES, code);
}

/** ISO 4217 minor-unit digits; `null` for codes outside the list. */
export function currencyMinorUnits(code: string): number | null {
  return isCurrencyCode(code) ? ISO_4217_CURRENCIES[code] : null;
}

/**
 * Decimals of the stored minor units, for every amount in the product. Never Intl's own
 * count: it drops the decimals of COP, HUF and others, while payments keep two.
 */
export function currencyExponent(code: string): number {
  return currencyMinorUnits(code.toUpperCase()) ?? 2;
}

/** Intl options that never round a price: whole amounts keep the usual look, the others show every decimal. */
export function moneyFormatOptions(minor: number, currency: string): Intl.NumberFormatOptions {
  const digits = currencyExponent(currency);
  return {
    style: 'currency',
    currency,
    maximumFractionDigits: digits,
    ...(minor % 10 ** digits === 0 ? {} : { minimumFractionDigits: digits }),
  };
}

/** Whole units here and in ISO 4217, but Stripe still counts them in hundredths (https://docs.stripe.com/currencies#special-cases). */
const stripeFactor = (currency: string): number => (/^(?:ISK|UGX)$/i.test(currency) ? 100 : 1);

/** Minor units → the `amount` Stripe expects. */
export function toStripeAmount(minor: number, currency: string): number {
  return minor * stripeFactor(currency);
}

/** `amount` from Stripe → minor units, always whole: they go into integer columns. */
export function fromStripeAmount(amount: number, currency: string): number {
  return Math.round(amount / stripeFactor(currency));
}
