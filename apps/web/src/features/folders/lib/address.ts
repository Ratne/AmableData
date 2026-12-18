import { folderSite, type PageAddress } from '@amable/api-types';
import type { FolderIndex } from './tree';

/**
 * An address as people read it, without the scheme. `base` is the workspace
 * address of the pages without a domain (`default_base_url` of `/pageHosts`).
 */
export function addressText({ host, path }: PageAddress, base: string): string {
  const root = host ?? base.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return path === '/' ? root : root + path;
}

/** `example.com/spring` for a folder whose pages live on a domain, null for the others. */
export function folderAddress(index: FolderIndex, folderId: string | null): string | null {
  const site = folderSite(index.byId, folderId);
  return site === null ? null : site.host + site.prefix;
}
