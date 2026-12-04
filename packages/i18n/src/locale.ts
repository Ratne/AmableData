/**
 * The one list of supported languages, with no catalog imports: the server and SPA
 * entries, the public widgets and the API schemas all read it (`@amable/i18n/locale`).
 * A new language starts here; the compiler then asks for its texts.
 */

export const LOCALES = ['en', 'it', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

/** Each language in its own name, for the pickers. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = { en: 'English', it: 'Italiano', es: 'Español' };

/** Language setting of forms, checkouts, calendars and signatures: `auto` follows the visitor. */
export const LOCALE_SETTINGS = ['auto', ...LOCALES] as const;
export type LocaleSetting = (typeof LOCALE_SETTINGS)[number];

/** English is the product default. */
export const DEFAULT_LOCALE: Locale = 'en';

export const THEMES = ['light', 'dark', 'system'] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = 'system';

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

export function isTheme(value: string): value is Theme {
  return (THEMES as readonly string[]).includes(value);
}

export function resolveLocale(value: string | null | undefined): Locale {
  return value !== null && value !== undefined && isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Supported language of a tag (`it-IT`, `it_IT` → `it`), or null. */
export function matchLocale(tag: string | null | undefined): Locale | null {
  const base = (tag ?? '').trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return isLocale(base) ? base : null;
}

/** An explicit setting, else the first supported language the visitor prefers, else English. */
export function resolvePublicLocale(setting: string, preferred: readonly string[]): Locale {
  if (isLocale(setting)) return setting;
  for (const tag of preferred) {
    const locale = matchLocale(tag);
    if (locale !== null) return locale;
  }
  return DEFAULT_LOCALE;
}

/**
 * Locale for numbers and dates. Spanish is one translation for many countries,
 * which write them differently, so it takes the region of the visitor's first
 * Spanish tag that names one: a country (`es-MX`) or Latin America (`es-419`).
 */
export function formatLocale(locale: Locale, preferred: readonly string[]): string {
  if (locale !== 'es') return locale;
  for (const tag of preferred) {
    const region = /^es[-_](?:[a-z]{4}[-_])?([a-z]{2}|419)(?![a-z\d])/i.exec(tag.trim())?.[1];
    if (region === undefined) continue;
    const regional = `es-${region.toUpperCase()}`;
    return Intl.NumberFormat.supportedLocalesOf(regional).length > 0 ? regional : locale;
  }
  return locale;
}

/**
 * Stored settings whose `locale` this release does not know, because a newer one
 * saved them, read as `auto`: one unknown language must not void the whole document.
 * For reads only; writes keep rejecting unknown languages.
 */
export function withKnownLocale(settings: unknown): unknown {
  if (typeof settings !== 'object' || settings === null || !('locale' in settings)) return settings;
  const known = (LOCALE_SETTINGS as readonly unknown[]).includes(settings.locale);
  return known ? settings : { ...settings, locale: 'auto' };
}

/** Replaces `{name}` placeholders from `vars`; unknown names stay as written. */
export function interpolate(message: string, vars?: Readonly<Record<string, string | number>>): string {
  if (vars === undefined) return message;
  return message.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/** Languages of an Accept-Language header, by preference. */
export function acceptLanguageTags(header: string | null | undefined): string[] {
  return (header ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.find((p) => p.trim().startsWith('q='));
      return { tag: tag.trim(), q: q === undefined ? 1 : Number(q.trim().slice(2)) || 0 };
    })
    .filter(({ tag }) => tag !== '' && tag !== '*')
    .sort((a, b) => b.q - a.q)
    .map(({ tag }) => tag);
}

/**
 * Best supported locale from an Accept-Language header (pre-login rule: the
 * UI follows the browser until the user has a saved preference).
 */
export function negotiateLocale(acceptLanguage: string | null | undefined): Locale {
  return resolvePublicLocale('auto', acceptLanguageTags(acceptLanguage));
}

// Intl constructors are costly and these helpers run per table row; formats are few, so cache them.
const MAX_CACHED_FORMATS = 200;
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const numberFormats = new Map<string, Intl.NumberFormat>();

function cached<T>(cache: Map<string, T>, key: string, create: () => T): T {
  let format = cache.get(key);
  if (format === undefined) {
    format = create();
    if (cache.size >= MAX_CACHED_FORMATS) cache.clear();
    cache.set(key, format);
  }
  return format;
}

/** Intl formatting bound to a locale and (tenant) time zone. */
export function formatDateTime(
  locale: string,
  value: number | Date,
  timeZone?: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string {
  const key = `${locale}|${timeZone ?? ''}|${JSON.stringify(options)}`;
  return cached(dateFormats, key, () => new Intl.DateTimeFormat(locale, { ...options, timeZone })).format(value);
}

export function formatNumber(
  locale: string,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  const key = `${locale}|${options === undefined ? '' : JSON.stringify(options)}`;
  return cached(numberFormats, key, () => new Intl.NumberFormat(locale, options)).format(value);
}
