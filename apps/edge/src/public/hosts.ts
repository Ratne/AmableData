import { SHORTLINK_HOST_GATEWAY_OP, type ShortlinkGatewayOps } from '@amable/api-types';
import type { Env } from '../env';
import { callCore, GatewayCallError, NO_CLIENT } from '../gateway';
import { cacheKey } from './cached';
import { makeAnswer } from './origin';

/**
 * Lookup of the hostnames dedicated to one function of a workspace (short
 * links, student portal): `shortlinks.host` through the public cache, then
 * 60 s per isolate. Used once per request by `./dedicated.ts`.
 */

const CACHE_TTL_MS = 60_000;
const MAX_ENTRIES = 5_000;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

export interface EdgeHost {
  readonly kind: 'shortlink' | 'portal';
  /** Empty only in shortlink answers kept from a core older than the portal. */
  readonly tenantId: string;
  readonly tenantSlug: string;
  /** Null for the dev portal mirror. */
  readonly domainId: string | null;
  /** The connected domain (the visit may be on its `www.`); null for the dev mirror and older answers. */
  readonly hostname: string | null;
}

class HostLookupError extends Error {
  override readonly name = 'HostLookupError';
}

export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; until: number }>();

  get(key: string, now: number): V | undefined {
    const hit = this.entries.get(key);
    if (hit === undefined) return undefined;
    if (hit.until <= now) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: V, now: number): void {
    if (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, until: now + CACHE_TTL_MS });
  }

  clear(): void {
    this.entries.clear();
  }
}

const hosts = new TtlCache<EdgeHost | null>();

/** Test hook. */
export function clearHostCache(): void {
  hosts.clear();
}

export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** The cached answer of the host op; anything unexpected is a failed lookup. */
function parseHost(value: unknown): EdgeHost | null {
  if (value === null) return null;
  const v = (typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const kind = v['kind'] ?? 'shortlink';
  const tenantId = typeof v['tenantId'] === 'string' ? v['tenantId'] : '';
  if (
    (kind !== 'shortlink' && kind !== 'portal') ||
    typeof v['tenantSlug'] !== 'string' ||
    (kind === 'portal' && tenantId === '')
  ) {
    throw new HostLookupError('invalid host answer');
  }
  return {
    kind,
    tenantId,
    tenantSlug: v['tenantSlug'],
    domainId: typeof v['domainId'] === 'string' ? v['domainId'] : null,
    hostname: typeof v['hostname'] === 'string' ? v['hostname'] : null,
  };
}

/**
 * What a hostname is: a dedicated host, or `null` for any other. Answers are
 * cached for 60 s per isolate; failures are not cached and throw
 * `HostLookupError`.
 */
export async function lookupHost(
  env: Env,
  hostname: string,
  now: number = Date.now(),
  ask: (url: string) => Promise<Response> = (url) => makeAnswer(cacheKey('host', url), env),
): Promise<EdgeHost | null> {
  const host = normalizeHost(hostname);
  if (env.CORE === undefined || host === '' || host.length > 253 || host.endsWith('.workers.dev'))
    return null;
  const cached = hosts.get(host, now);
  if (cached !== undefined) return cached;
  let answer: Response;
  try {
    answer = await ask(`https://${host}/`);
  } catch (error) {
    throw new HostLookupError(`host lookup failed: ${String(error)}`);
  }
  if (!answer.ok) throw new HostLookupError(`host lookup failed (${String(answer.status)})`);
  let body: unknown;
  try {
    body = await answer.json();
  } catch {
    throw new HostLookupError('invalid host answer');
  }
  const value = parseHost(body);
  hosts.set(host, value, now);
  return value;
}

/** Dev mirror `/_portal/<slug>`: the portal of that workspace (unknown slug: null). */
export async function lookupDevPortal(
  env: Env,
  slug: string,
  now: number = Date.now(),
): Promise<EdgeHost | null> {
  if (env.ENVIRONMENT !== 'dev' || !SLUG_RE.test(slug)) return null;
  const key = `/_portal/${slug}`;
  const cached = hosts.get(key, now);
  if (cached !== undefined) return cached;
  let value: EdgeHost | null;
  try {
    const { tenant } = await callCore<ShortlinkGatewayOps, typeof SHORTLINK_HOST_GATEWAY_OP>(
      env,
      SHORTLINK_HOST_GATEWAY_OP,
      { slug },
      NO_CLIENT,
      {},
    );
    value = { kind: 'portal', tenantId: tenant.id, tenantSlug: tenant.slug, domainId: null, hostname: null };
  } catch (error) {
    if (!(error instanceof GatewayCallError) || error.body.status !== 404) {
      throw new HostLookupError(`dev portal lookup failed: ${String(error)}`);
    }
    value = null;
  }
  hosts.set(key, value, now);
  return value;
}
