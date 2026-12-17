import { linkTokenOf } from './router';

/**
 * Reads the magic link token of the address (`#token=…`) and takes the hash
 * out of the address bar and the history entry.
 */
export function takeLinkToken(): string | null {
  const token = linkTokenOf(location.hash);
  if (location.hash !== '') history.replaceState(null, '', location.pathname + location.search);
  return token;
}

/**
 * First module of the app (imported before everything else): the token leaves
 * the address before any other script (Turnstile) is loaded or can read
 * `location` (spec §5.2).
 */
export const LINK_TOKEN = takeLinkToken();
