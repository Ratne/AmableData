import { randomToken, sha256Hex } from './crypto';

/**
 * API keys use `amb_live_` or `amb_agent_`; only the SHA-256 hash and a short visible
 * prefix are stored. The full key is returned exactly once at creation.
 */
export const API_KEY_PREFIX = 'amb_live_';
const AGENT_API_KEY_PREFIX = 'amb_agent_';

export type ApiKeyKind = 'api' | 'agent';

export interface GeneratedApiKey {
  readonly key: string;
  readonly prefix: string;
  readonly hash: string;
}

export async function generateApiKey(kind: ApiKeyKind = 'api'): Promise<GeneratedApiKey> {
  const marker = kind === 'agent' ? AGENT_API_KEY_PREFIX : API_KEY_PREFIX;
  const key = `${marker}${randomToken(32)}`;
  return { key, prefix: key.slice(0, marker.length + 6), hash: await sha256Hex(key) };
}

export function looksLikeApiKey(value: string): boolean {
  return [API_KEY_PREFIX, AGENT_API_KEY_PREFIX].some(
    (prefix) => value.startsWith(prefix) && value.length > prefix.length + 26,
  );
}

export function hashApiKey(key: string): Promise<string> {
  return sha256Hex(key);
}

/**
 * Scope cap: returns the requested scopes the creator's role does NOT grant.
 * An empty result means the key may be created.
 */
export function scopesExceedingRole<P extends string>(
  requested: readonly P[],
  granted: ReadonlySet<P> | readonly P[],
): P[] {
  const allowed = granted instanceof Set ? granted : new Set(granted as readonly P[]);
  return requested.filter((scope) => !allowed.has(scope));
}

/** Effective permissions of a key at request time: scopes ∩ creator's current role. */
export function effectiveKeyPermissions<P extends string>(
  scopes: readonly P[],
  creatorPermissions: readonly P[],
): Set<P> {
  const granted = new Set(creatorPermissions);
  return new Set(scopes.filter((scope) => granted.has(scope)));
}
