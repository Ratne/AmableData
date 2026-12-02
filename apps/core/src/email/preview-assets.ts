import type { Context } from 'hono';
import { edgeOrigin } from '../env';
import { getTenant, type AppEnv } from '../middleware';

/** Match the public media endpoint of this tenant, where assets are served directly from storage. */
export function workspaceEmailAssetBase(c: Context<AppEnv>): string {
  const { slug } = getTenant(c).tenant;
  return `${edgeOrigin(c.env)}/m/${slug}/`;
}

export function isWorkspaceEmailAsset(url: string, base: string): boolean {
  return url.startsWith(base) && /^[A-Za-z0-9]{10,40}\.[a-z0-9]{2,5}$/.test(url.slice(base.length));
}

export function workspaceEmailAsset(c: Context<AppEnv>): (url: string) => boolean {
  const base = workspaceEmailAssetBase(c);
  return (url) => isWorkspaceEmailAsset(url, base);
}
