import { DEFAULT_LOCALE, loadCatalog, LOCALE_NAMES, LOCALES, type Catalog } from '@amable/i18n/client';
import {
  acceptLanguageTags,
  formatDateTime,
  formatLocale,
  formatNumber,
  matchLocale,
  negotiateLocale,
  resolvePublicLocale,
  withKnownLocale,
} from '@amable/i18n/locale';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../..');
const text = (catalog: Catalog) => catalog as Readonly<Record<string, string>>;
/** The set, not the count: a translation may repeat a value. Liquid's `{{ name }}` is not a placeholder. */
const placeholders = (message: string) =>
  [...new Set([...message.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)].map((m) => m[1]))].sort().join();

/** Product names, the same in every language. */
const SAME_EVERYWHERE = new Set([
  'forms.connector.facebook_capi',
  'forms.connector.tiktok_events',
  'commerce.managed.toggle',
  'analytics.integrations.search_console.name',
]);
/** Words outside placeholders: `{from} – {to}` has none. */
const words = (message: string) => message.replace(/\{+\w+\}+/g, '').match(/\p{L}{2,}/gu)?.length ?? 0;

describe.each(LOCALES.filter((l) => l !== DEFAULT_LOCALE))('the %s catalog', (locale) => {
  it('has the keys and placeholders of the English one', async () => {
    const en = text(await loadCatalog(DEFAULT_LOCALE));
    const other = text(await loadCatalog(locale));
    expect(Object.keys(other).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(en).filter((k) => placeholders(en[k] ?? '') !== placeholders(other[k] ?? ''))).toEqual([]);
  });

  it('translates every sentence', async () => {
    const en = text(await loadCatalog(DEFAULT_LOCALE));
    const other = text(await loadCatalog(locale));
    const copies = Object.keys(en).filter(
      (k) => !SAME_EVERYWHERE.has(k) && en[k] === other[k] && words(en[k] ?? '') >= 3,
    );
    expect(copies).toEqual([]);
  });
});

describe('language registry', () => {
  it('matches regional tags and follows the order of the visitor', () => {
    expect([matchLocale('it-IT'), matchLocale('IT_it'), matchLocale('ita'), matchLocale(null)]).toEqual(['it', 'it', null, null]);
    expect(resolvePublicLocale('en', ['it'])).toBe('en');
    expect(resolvePublicLocale('zz', ['de-DE', 'it-CH', 'en'])).toBe('it');
    expect(resolvePublicLocale('auto', ['de'])).toBe('en');
    expect(acceptLanguageTags('en;q=0.5, *;q=0.1, it-IT')).toEqual(['it-IT', 'en']);
    expect([negotiateLocale('de, it;q=0.8, en;q=0.5'), negotiateLocale(undefined)]).toEqual(['it', 'en']);
  });

  it('formats Spanish for the country of the visitor', () => {
    expect(formatLocale('es', ['es-MX', 'es-ES'])).toBe('es-MX');
    expect(formatLocale('es', ['es_mx'])).toBe('es-MX');
    expect(formatLocale('es', ['en-US', 'es', 'es-AR'])).toBe('es-AR');
    expect(formatLocale('es', ['es-419', 'es', 'es-ES'])).toBe('es-419');
    for (const none of [[], ['es'], ['en-MX', 'it-IT'], ['est-EE', 'es-valencia', '']]) {
      expect(formatLocale('es', none)).toBe('es');
    }
    // "Español (Latinoamérica)" names no country.
    expect(formatLocale('es', ['es-419', 'es', 'en'])).toBe('es-419');
    expect(formatNumber(formatLocale('es', ['es-419']), 1_234_567.5)).toBe('1,234,567.5');
    expect(formatNumber(formatLocale('es', ['es-ES']), 1_234_567.5)).toBe('1.234.567,5');
    expect(formatNumber(formatLocale('es', ['es-MX']), 1_234_567.5)).toBe('1,234,567.5');
  });

  it('leaves the formats of the other languages alone', () => {
    const preferred = ['es-MX', 'en-GB', 'it-CH', 'de-DE'];
    for (const locale of LOCALES.filter((l) => l !== 'es')) expect(formatLocale(locale, preferred)).toBe(locale);
    const day = Date.UTC(2026, 11, 4);
    const date = (locale: 'en' | 'it') => formatDateTime(formatLocale(locale, preferred), day, 'UTC', { dateStyle: 'short' });
    expect([date('en'), date('it')]).toEqual(['12/4/26', '04/12/26']);
    const number = (locale: 'en' | 'it') => formatNumber(formatLocale(locale, preferred), 1_234_567.5);
    expect([number('en'), number('it')]).toEqual(['1,234,567.5', '1.234.567,5']);
  });

  it('reads an unknown stored language as automatic and nothing else', () => {
    expect(withKnownLocale({ locale: 'zz', heading: 'x' })).toEqual({ locale: 'auto', heading: 'x' });
    for (const same of [{ locale: 'it' }, { locale: 'auto' }, { heading: 'x' }, null, 'x']) expect(withKnownLocale(same)).toBe(same);
  });

  it('is the only place that names languages', () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
      });
    const codes = Object.keys(LOCALE_NAMES).join('|');
    const branch = new RegExp(`(?:[=!]==\\s*|startsWith\\()['"](?:${codes})['"]|['"]en['"]\\s*(?:\\||,)\\s*['"]it['"]|['"]it['"]\\s*(?:\\||,)\\s*['"]en['"]`);
    const found = ['apps', 'packages']
      .flatMap((group) => readdirSync(join(root, group)).map((name) => join(root, group, name, 'src')))
      .filter((dir) => !dir.endsWith('app-cli/src'))
      .flatMap((dir) => sources(dir))
      .filter((file) => !file.endsWith('packages/i18n/src/locale.ts'))
      .flatMap((file) =>
        readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (branch.test(line) ? [`${relative(root, file)}:${String(i + 1)}`] : [])),
      );
    expect(found).toEqual([]);
  });
});
