import { wwwParent } from '@amable/api-types';
import type { Env } from '../env';

function hostOf(origin: string | undefined): string[] {
  try {
    return origin === undefined || origin === '' ? [] : [new URL(origin).hostname.toLowerCase()];
  } catch {
    return [];
  }
}

/** Hostnames of the installation itself (edge and app): never a workspace's web function. */
export const reservedHostnames = (env: Env): string[] => [
  ...(env.EDGE_HOSTNAME === undefined || env.EDGE_HOSTNAME === '' ? [] : [env.EDGE_HOSTNAME]),
  ...hostOf(env.EDGE_ORIGIN),
  ...hostOf(env.APP_ORIGIN),
];

/** SQL: whether hostname `host` (an expression) has a web function of its own. */
export const hasOwnFunction = (host: string): string =>
  `(EXISTS (SELECT 1 FROM domains w WHERE w.hostname = ${host} AND w.kind <> 'sending')
    OR EXISTS (SELECT 1 FROM tracking_domains w WHERE w.hostname = ${host}))`;

/**
 * SQL on `domains d`: the row answering hostname `?1`. Its own, or the first-level
 * domain it is the `www.` of (`?2`) when nothing else uses it. Bind `hostParams`.
 */
export const SERVES_HOST = `(d.hostname = ?1 OR (d.hostname = ?2 AND d.kind <> 'sending' AND NOT ${hasOwnFunction('?1')}))`;

export function hostParams(env: Env, hostname: string): [string, string] {
  const host = hostname.toLowerCase();
  return [host, reservedHostnames(env).includes(host) ? host : wwwParent(host)];
}
