import { describe, expect, it } from 'vitest';
import { parseCsvPreview } from '../src/features/crm/import-mapping';
import {
  csvText,
  guessLinkColumns,
  importKey,
  importLinks,
  outcomeCsv,
} from '../src/features/shortlinks/lib/import';

const FILE = [
  'Nome;Tipo redirect;Slug;URL destinazione;Clic;Clic unici',
  'Spring sale;307;/spring;https://shop.example/spring?utm_source=mail&utm_source=qr;1.204;1100',
  ';301;/QR-2;https://shop.example/qr;;0',
  '"Name; with separator";301;/three;https://shop.example/3;7;7',
  '',
].join('\r\n');

const read = (text: string) => {
  const [headers = [], ...rows] = parseCsvPreview(text, Infinity);
  return { headers, rows, columns: guessLinkColumns(headers) };
};

describe('short link import', () => {
  it('maps a redirect export: slug, destination, name and total clicks', () => {
    const { rows, columns } = read(FILE);
    expect(columns).toEqual({ key: 2, url: 3, title: 0, clicks: 4 });
    expect(importLinks(rows, columns)).toEqual([
      {
        key: 'spring',
        url: 'https://shop.example/spring?utm_source=mail&utm_source=qr',
        title: 'Spring sale',
        clicks: 1204,
      },
      { key: 'QR-2', url: 'https://shop.example/qr', title: null, clicks: 0 },
      { key: 'three', url: 'https://shop.example/3', title: 'Name; with separator', clicks: 7 },
    ]);
  });

  it('recognises the headers of other services and leaves the rest to the user', () => {
    expect(guessLinkColumns(['Title', 'Short URL', 'Long URL', 'Clicks'])).toEqual({
      key: 1,
      url: 2,
      title: 0,
      clicks: 3,
    });
    expect(guessLinkColumns(['keyword', 'url', 'title', 'timestamp', 'ip', 'clicks'])).toEqual({
      key: 0,
      url: 1,
      title: 2,
      clicks: 5,
    });
    expect(guessLinkColumns(['Título', 'foo'])).toEqual({
      key: null,
      url: null,
      title: 0,
      clicks: null,
    });
  });

  it('takes the key out of paths and full short URLs', () => {
    for (const value of [
      'promo',
      ' /promo ',
      '/promo/',
      'go.example.com/promo',
      'https://go.example.com/promo',
    ]) {
      expect(importKey(value), value).toBe('promo');
    }
    // Not supported here: the server reports it instead of guessing another key.
    expect(importKey('/spring/promo')).toBe('spring/promo');
    expect(importKey('https://go.example.com/')).toBe('');
  });

  it('ignores clicks that are not a count and rows shorter than the header', () => {
    const columns = { key: 0, url: 1, title: null, clicks: 2 };
    const clicks = (value: string) =>
      importLinks([['a', 'https://x.test', value]], columns)[0]?.clicks;
    expect(["1'204", '1 204', '1,234,567', '1204'].map(clicks)).toEqual([
      1204, 1204, 1234567, 1204,
    ]);
    // Decimals, dates, negative numbers and values no counter reaches (ids, phone numbers).
    for (const value of ['12.0', '1,204.00', '31.12.2025', '-3', 'n/a', '', '393331234567']) {
      expect(clicks(value), value).toBe(0);
    }
    expect(importLinks([['a']], columns)).toEqual([{ key: 'a', url: '', title: null, clicks: 0 }]);
  });

  it('reads files saved by Excel in the Windows encoding', () => {
    expect(csvText(new TextEncoder().encode('Novità').buffer)).toBe('Novità');
    expect(csvText(Uint8Array.from([0x4e, 0x6f, 0x76, 0x69, 0x74, 0xe0]).buffer)).toBe('Novità');
  });

  it('writes the outcome next to every original row', () => {
    const { headers, rows } = read('Slug;URL\n/a;https://x.test/?a=1,2\n/b');
    const csv = outcomeCsv(headers, rows, 'Outcome', (i) => (i === 0 ? 'Imported' : 'Bad URL'));
    expect(csv).toBe('Slug,URL,Outcome\r\n/a,"https://x.test/?a=1,2",Imported\r\n/b,,Bad URL');
  });
});
