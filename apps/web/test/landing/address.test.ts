import type { LandingPage } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import { pageResources } from '../../src/features/analytics/funnel-builder/resources';
import { normalizePath } from '../../src/features/landing/components/common';
import {
  changedFields,
  hostChoices,
  joinPath,
  pageAddress,
  splitPath,
} from '../../src/features/landing/lib/address';

const BASE = 'https://t.example.com/p/demo';
const at = (host: string | null, path: string) => ({
  host,
  path,
  public_url: host === null ? `${BASE}${path === '/' ? '' : path}` : `https://${host}${path}`,
});

describe('page addresses', () => {
  it('reads the same as the public address, without the scheme', () => {
    expect(pageAddress(at('a.com', '/shop/offer'))).toBe('a.com/shop/offer');
    expect(pageAddress(at('a.com', '/'))).toBe('a.com');
    expect(pageAddress(at(null, '/offer'))).toBe('t.example.com/p/demo/offer');
    expect(pageAddress(at(null, '/'))).toBe('t.example.com/p/demo');
  });

  it.each([
    ['', '/offer', { fixed: '', own: '/offer' }],
    ['', '/', { fixed: '', own: '/' }],
    ['/shop', '/shop', { fixed: '/shop', own: '/' }],
    ['/shop', '/shop/offer', { fixed: '/shop', own: '/offer' }],
    ['/shop', '/shop/shop', { fixed: '/shop', own: '/shop' }],
    // The folders read before or after the page: nothing is given as theirs.
    ['/shop', '/shopping', { fixed: '', own: '/shopping' }],
  ])('edits the own part of a path under "%s": %s', (prefix, path, split) => {
    expect(splitPath(prefix, path)).toEqual(split);
    expect(joinPath(split.fixed, split.own)).toBe(path);
  });

  it.each([
    [' Caffè & tè/Più ', '/caffe-te/piu'],
    ['/Offerta 50%/', '/offerta-50-'],
    ['', '/'],
    ['/a_b.c~d-e/f', '/a_b.c~d-e/f'],
  ])('turns the path "%s" into one the server takes', (typed, path) => {
    expect(normalizePath(typed)).toBe(path);
  });

  it('offers the connected domains no folder has, and the current one anyway', () => {
    const domains = [
      { hostname: 'www.folder.com', status: 'verified' },
      { hostname: 'free.com', status: 'verified' },
      { hostname: 'waiting.com', status: 'pending' },
    ] as const;
    const folders = [{ host: 'folder.com' }, { host: null }];
    expect(hostChoices(domains, folders, null)).toEqual(['free.com']);
    expect(hostChoices(domains, folders, 'free.com')).toEqual(['free.com']);
    expect(hostChoices(domains, folders, 'waiting.com')).toEqual(['waiting.com', 'free.com']);
    expect(hostChoices(domains, folders, 'www.folder.com')).toEqual(['www.folder.com', 'free.com']);
  });

  it('sends only the changed fields of a page', () => {
    const saved = {
      title: 'Offer',
      path: '/shop/offer',
      host: 'a.com' as string | null,
      seo: { title: null as string | null, noindex: false },
      settings: { lang: 'it' as string | null },
    };
    expect(changedFields(saved, structuredClone(saved))).toEqual({});
    expect(changedFields(saved, { ...saved, title: 'New', host: null })).toEqual({
      title: 'New',
      host: null,
    });
    expect(changedFields(saved, { ...saved, seo: { title: 'SEO', noindex: false } })).toEqual({
      seo: { title: 'SEO' },
    });
  });
});

describe('pages in the funnel builder', () => {
  const page = (id: string, title: string, host: string | null, path: string) =>
    ({ id, title, deleted_at: null, ...at(host, path) }) as LandingPage;

  it('adds the address to the pages with the same title', () => {
    const names = pageResources([
      page('1', 'Offer', 'a.com', '/offer'),
      page('2', 'Home', 'a.com', '/'),
      page('3', 'Home', null, '/home'),
      page('4', '', 'b.com', '/x'),
      { ...page('5', 'Offer', 'b.com', '/offer'), deleted_at: '2026-12-18T00:00:00.000Z' },
    ]).map(({ name }) => name);
    expect(names).toEqual(['Offer', 'Home (a.com)', 'Home (t.example.com/p/demo/home)', 'b.com/x']);
    // The palette searches this too.
    expect(pageResources([page('1', 'Offer', 'a.com', '/offer')])[0]?.address).toBe('a.com/offer');
  });

  it('keeps the name within a step label', () => {
    const title = 'x'.repeat(95);
    const [first] = pageResources([
      page('1', title, 'a.com', '/1'),
      page('2', title, 'a.com', '/2'),
    ]);
    expect(first?.name).toHaveLength(100);
  });
});
