/** `www.example.com` and `example.com` are one site: both lead to the same pages and settings. */
export const bareHost = (host: string): string => (host.startsWith('www.') ? host.slice(4) : host);

/** The same site with `www.` added or removed. */
export const wwwTwin = (host: string): string => (host.startsWith('www.') ? host.slice(4) : `www.${host}`);

/** Whether a host is the listed one (with or without `www.`) or one of its subdomains. */
export const hostMatches = (listed: string, host: string): boolean =>
  bareHost(host) === bareHost(listed) || host.endsWith(`.${listed}`);

/** Labels registries sell names under (`example.co.uk`, `example.com.br`). */
const REGISTRY_LABEL = /^(?:ac|co|com|edu|gob|gov|gouv|ltd|net|nom|org|or|ne)$/;

/**
 * A first-level domain (`example.com`, `example.co.uk`), not one of its subdomains.
 * shortcut: the common country registries, use the Public Suffix List if another one is needed.
 */
export function isFirstLevelDomain(host: string): boolean {
  const labels = host.split('.');
  return (
    labels.length === 2 ||
    (labels.length === 3 && labels[2]?.length === 2 && REGISTRY_LABEL.test(labels[1] ?? ''))
  );
}

/** The first-level domain a `www.` host comes with (`www.example.com` → `example.com`), else the host itself. */
export const wwwParent = (host: string): string => (isFirstLevelDomain(bareHost(host)) ? bareHost(host) : host);
