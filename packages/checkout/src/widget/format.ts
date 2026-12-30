import { currencyExponent, moneyFormatOptions } from '@amable/api-types/currencies';
import type { CheckoutStrings } from '../strings';

export function formatMoney(minor: number, currency: string, locale: string): string {
  const major = minor / 10 ** currencyExponent(currency);
  try {
    return new Intl.NumberFormat(locale, moneyFormatOptions(minor, currency)).format(major);
  } catch {
    return `${major.toFixed(currencyExponent(currency))} ${currency}`;
  }
}

export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));
}

export function everyLabel(
  strings: CheckoutStrings,
  interval: keyof CheckoutStrings['every'],
  count: number,
): string {
  const [one, many] = strings.every[interval];
  return count === 1 ? one : fill(many, { n: count });
}

/** Opening time in the time zone of the checkout, named when it is not the one of the visitor. */
export function formatInstant(at: number, timeZone: string, locale: string): string {
  const year = (value: number) => new Date(value).getFullYear();
  const local = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
    ...(year(at) === year(Date.now()) ? {} : { year: 'numeric' }),
    ...(local === timeZone ? {} : { timeZoneName: 'short' }),
  }).format(at);
}

export function seatsText(strings: CheckoutStrings, left: number): string {
  return left === 1 ? strings.oneSeatLeft : fill(strings.seatsLeft, { n: left });
}
