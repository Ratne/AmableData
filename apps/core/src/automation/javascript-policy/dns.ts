import type { HostResolver } from '@amable/auth/security';

/** Resolve both address families with the public resolver before giving a credential to an endpoint. */
export function publicResolver(query: typeof fetch = fetch): HostResolver {
  return async (hostname) => {
    if (hostname.includes(':') || /^[0-9.]+$/.test(hostname)) return [hostname];
    const records = await Promise.all(
      ['A', 'AAAA'].map(async (type) => {
        const url = new URL('https://cloudflare-dns.com/dns-query');
        url.searchParams.set('name', hostname);
        url.searchParams.set('type', type);
        const response = await query(url, {
          headers: { accept: 'application/dns-json' },
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        if (!response.ok) throw new Error('Public DNS lookup unavailable.');
        const data = await response.json<{
          Status: number;
          TC?: boolean;
          Answer?: { type: number; data: string }[];
        }>();
        if (data.Status !== 0 || data.TC) throw new Error('Public DNS lookup unavailable.');
        return (data.Answer ?? [])
          .filter((record) => record.type === 1 || record.type === 28)
          .map((record) => record.data);
      }),
    );
    return records.flat();
  };
}
