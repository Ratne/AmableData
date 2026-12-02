import type { Context } from 'hono';
import { edgeOrigin } from '../env';
import { getTenant, type AppEnv } from '../middleware';

/** Match the public media endpoint of this tenant, where assets are served directly from storage. */
export function workspaceEmailAsset(c: Context<AppEnv>): (url: string) => boolean {
  const { slug } = getTenant(c).tenant;
  const base = `${edgeOrigin(c.env)}/m/${slug}/`;
  return (url) =>
    url.startsWith(base) && /^[A-Za-z0-9]{10,40}\.[a-z0-9]{2,5}$/.test(url.slice(base.length));
}
