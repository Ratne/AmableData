import { SHORTLINK_IMPORT_MAX_CLICKS, type ImportShortlinksInput } from '@amable/api-types';
import { toCsv } from '../../analytics/reports-ads/model';

/** CSV of another short link service → rows of `POST /shortlinks/import`. */

export const LINK_IMPORT_FIELDS = ['key', 'url', 'title', 'clicks'] as const;
export type LinkImportField = (typeof LINK_IMPORT_FIELDS)[number];
/** Column index of each field; null: not in the file. */
export type LinkImportColumns = Readonly<Record<LinkImportField, number | null>>;

/** Header spellings (en/it/es, letters and digits only) in order of preference. */
const ALIASES: Readonly<Record<LinkImportField, readonly string[]>> = {
  key: [
    'slug',
    'key',
    'alias',
    'keyword',
    'slashtag',
    'backhalf',
    'shortcode',
    'path',
    'shorturl',
    'shortlink',
    'linkcorto',
    'enlacecorto',
    'link',
    'code',
    'codice',
  ],
  url: [
    'urldestinazione',
    'destinationurl',
    'urldestino',
    'urldidestinazione',
    'urldedestino',
    'longurl',
    'originalurl',
    'targeturl',
    'redirecturl',
    'destinazione',
    'destination',
    'destino',
    'target',
    'longlink',
    'url',
  ],
  title: ['title', 'titolo', 'titulo', 'nome', 'name', 'nombre', 'linkname'],
  clicks: [
    'clic',
    'click',
    'clicks',
    'clics',
    'totalclicks',
    'clicktotali',
    'clictotali',
    'clicstotales',
    'engagements',
    'visits',
    'visite',
    'visitas',
    'hits',
  ],
};

const normalize = (header: string) =>
  header
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

export function guessLinkColumns(headers: readonly string[]): LinkImportColumns {
  const names = headers.map(normalize);
  const find = (field: LinkImportField) => {
    const alias = ALIASES[field].find((name) => names.includes(name));
    return alias === undefined ? null : names.indexOf(alias);
  };
  return { key: find('key'), url: find('url'), title: find('title'), clicks: find('clicks') };
}

/** `/promo`, `go.example.com/promo` and `https://go.example.com/promo` → `promo`. */
export function importKey(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^[^/]*\.[^/]*\//, '')
    .replace(/^\/+|\/+$/g, '');
}

export function importLinks(
  rows: readonly (readonly string[])[],
  columns: LinkImportColumns,
): ImportShortlinksInput['links'] {
  return rows.map((row) => {
    const cell = (field: LinkImportField) => {
      const index = columns[field];
      return index === null ? '' : (row[index] ?? '').trim();
    };
    // Whole numbers, with or without thousands separators: decimals, dates and ids are not a count.
    const count = /^(?:\d+|\d{1,3}(?:[.,\s']\d{3})+)$/.test(cell('clicks'))
      ? Number(cell('clicks').replace(/\D/g, ''))
      : 0;
    return {
      key: importKey(cell('key')),
      url: cell('url'),
      title: cell('title') || null,
      clicks: count > SHORTLINK_IMPORT_MAX_CLICKS ? 0 : count,
    };
  });
}

/** UTF-8, or the Windows encoding Excel uses for a plain "CSV". */
export function csvText(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The file with one more column: what happened to each row. */
export function outcomeCsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  outcomeHeader: string,
  outcome: (index: number) => string,
): string {
  return toCsv([
    [...headers, outcomeHeader],
    ...rows.map((row, i) => [...headers.map((_, column) => row[column] ?? ''), outcome(i)]),
  ]);
}
