import { bareHost, type Folder } from '@amable/api-types';
import { addressText } from '../../folders/lib/address';
import type { LandingPage, PageHosts } from '../api/types';

/** Address of a saved page without the scheme; `public_url` already names the workspace one. */
export function pageAddress({
  host,
  path,
  public_url,
}: Pick<LandingPage, 'host' | 'path' | 'public_url'>): string {
  return addressText({ host, path }, path === '/' ? public_url : public_url.slice(0, -path.length));
}

/** A page path split into the part its folders give, which stays, and the page's own one. */
export function splitPath(prefix: string, path: string): { fixed: string; own: string } {
  if (path === prefix) return { fixed: prefix, own: '/' };
  return prefix !== '' && path.startsWith(`${prefix}/`)
    ? { fixed: prefix, own: path.slice(prefix.length) }
    : { fixed: '', own: path };
}

export const joinPath = (fixed: string, own: string): string =>
  fixed !== '' && own === '/' ? fixed : fixed + own;

/** Domains a page outside the folders with a domain can take, and the one it has whatever its state. */
export function hostChoices(
  domains: PageHosts['data'],
  folders: readonly Pick<Folder, 'host'>[],
  current: string | null,
): string[] {
  const owned = new Set(folders.flatMap(({ host }) => (host === null ? [] : [bareHost(host)])));
  const free = domains
    .filter(({ hostname, status }) => status === 'verified' && !owned.has(bareHost(hostname)))
    .map(({ hostname }) => hostname);
  return current === null || free.includes(current) ? free : [current, ...free];
}

/** Fields of `next` that differ from `saved`, also inside `seo` and `settings`. */
export function changedFields<T extends object>(saved: T, next: T): Partial<T> {
  const before = saved as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    const old = before[key];
    if (typeof value === 'object' && value !== null && typeof old === 'object' && old !== null) {
      const inner = changedFields(old, value as object);
      if (Object.keys(inner).length > 0) out[key] = inner;
    } else if (value !== old) {
      out[key] = value;
    }
  }
  return out as Partial<T>;
}
