import type { Locale } from '@amable/i18n/locale';

/** Formatting and theme helpers of the portal app (pure). */

/** `4:05`, `12:34`, `1:02:03`; null for no or invalid length. */
export function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${String(h)}:${String(m).padStart(2, '0')}:${s}` : `${String(m)}:${s}`;
}

const UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** File size in the student's number format (`1,5 MB` in Italian). */
export function formatBytes(bytes: number, locale: Locale): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 0 ? 0 : 1 });
  return `${number.format(value)} ${UNITS[unit] ?? 'B'}`;
}

/** Plural of the lesson count (it/en/es: one and other). */
export function lessonCount(
  count: number,
  strings: { readonly lessonsOne: string; readonly lessonsOther: string },
): string {
  return count === 1 ? strings.lessonsOne : strings.lessonsOther.replace('{count}', String(count));
}

export const DEFAULT_PRIMARY = '#4f46e5';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const WHITE = '#ffffff';
const INK = '#111827';

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio of two `#rrggbb` colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Colours of the page from the workspace primary colour: the text on primary
 * buttons is white or ink, whichever reads better; links and focus rings use
 * the primary only when it reads on white (4.5:1), ink otherwise.
 */
export function themeColors(color: string | null): {
  primary: string;
  onPrimary: string;
  accent: string;
} {
  const primary = color !== null && HEX_RE.test(color) ? color.toLowerCase() : DEFAULT_PRIMARY;
  const onPrimary = contrastRatio(primary, WHITE) >= contrastRatio(primary, INK) ? WHITE : INK;
  const accent = contrastRatio(primary, WHITE) >= 4.5 ? primary : INK;
  return { primary, onPrimary, accent };
}
