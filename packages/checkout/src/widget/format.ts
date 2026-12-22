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
