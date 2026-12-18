import type { Folder } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import { addressChangesOf, addressError } from '../../src/features/folders/api';
import { addressText, folderAddress } from '../../src/features/folders/lib/address';
import { indexFolders } from '../../src/features/folders/lib/tree';
import { TenantApiError } from '../../src/lib/tenant-api';

const folder = (id: string, parent_id: string | null, site: Partial<Folder> = {}): Folder => ({
  id,
  kind: 'page',
  parent_id,
  name: id,
  position: 0,
  depth: 1,
  item_count: 0,
  total_count: 0,
  has_code: false,
  host: null,
  slug: '',
  created_at: '2026-12-18T00:00:00.000Z',
  updated_at: '2026-12-18T00:00:00.000Z',
  ...site,
});

describe('addressText', () => {
  const base = 'https://pages.example.test/p/acme/';

  it('shows the domain of the page, or the workspace address without the scheme', () => {
    expect(addressText({ host: 'example.com', path: '/offer' }, base)).toBe('example.com/offer');
    expect(addressText({ host: null, path: '/offer' }, base)).toBe(
      'pages.example.test/p/acme/offer',
    );
  });

  it('leaves out the slash of a home page', () => {
    expect(addressText({ host: 'example.com', path: '/' }, base)).toBe('example.com');
    expect(addressText({ host: null, path: '/' }, base)).toBe('pages.example.test/p/acme');
  });
});

describe('folderAddress', () => {
  const index = indexFolders([
    folder('site', null, { host: 'example.com' }),
    folder('workshop', 'site', { slug: 'workshop' }),
    folder('drafts', 'workshop'),
    folder('spring', 'drafts', { slug: 'spring' }),
    folder('plain', null),
    folder('left', 'plain', { slug: 'kept' }),
  ]);

  it('joins the domain and the paths of the folders in between', () => {
    expect(folderAddress(index, 'site')).toBe('example.com');
    expect(folderAddress(index, 'workshop')).toBe('example.com/workshop');
    expect(folderAddress(index, 'drafts')).toBe('example.com/workshop');
    expect(folderAddress(index, 'spring')).toBe('example.com/workshop/spring');
  });

  it('is null outside a folder with a domain, whatever path the folder has', () => {
    expect(folderAddress(index, 'left')).toBeNull();
    expect(folderAddress(index, 'missing')).toBeNull();
    expect(folderAddress(index, null)).toBeNull();
  });
});

describe('refused addresses', () => {
  const t = ((key: string) => key) as Parameters<typeof addressError>[0];
  const refused = (status: number, path: string, message: string) =>
    new TenantApiError(status, 'x', null, [{ path, message }]);

  it('reads next to the field, in the words of the user', () => {
    expect(addressError(t, refused(409, 'host', 'taken'))).toBe('folders.address.hostTaken');
    expect(addressError(t, refused(422, 'host', 'a.com is not connected'))).toBe(
      'a.com is not connected',
    );
    expect(addressError(t, refused(422, 'slug', 'p is reserved'))).toBe(
      'folders.address.pathReserved',
    );
    expect(addressError(t, refused(422, 'slug', 'too long'))).toBe('too long');
  });

  it('are listed only for a conflict about them', () => {
    const addresses = { total: 1 };
    const answer = (status: number, body: unknown) =>
      new TenantApiError(status, 'x', null, [], body);
    expect(addressChangesOf(answer(409, { addresses }))).toBe(addresses);
    expect(addressChangesOf(answer(409, { error: 'conflict' }))).toBeNull();
    expect(addressChangesOf(answer(409, null))).toBeNull();
    expect(addressChangesOf(answer(422, { addresses }))).toBeNull();
    expect(addressChangesOf(new Error('offline'))).toBeNull();
  });
});
