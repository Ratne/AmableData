/** `www.example.com` and `example.com` are one site: both lead to the same pages and settings. */
export const bareHost = (host: string): string => (host.startsWith('www.') ? host.slice(4) : host);

/** The same site with `www.` added or removed. */
export const wwwTwin = (host: string): string => (host.startsWith('www.') ? host.slice(4) : `www.${host}`);

/** Whether a host is the listed one (with or without `www.`) or one of its subdomains. */
export const hostMatches = (listed: string, host: string): boolean =>
  bareHost(host) === bareHost(listed) || host.endsWith(`.${listed}`);
