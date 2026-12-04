import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSiteConfigCache, localCounters } from '../src/analytics/pipeline';
import { analyticsRoutes } from '../src/analytics/routes';
import { runRetention } from '../src/analytics/store/retention';
import { gunzipLines } from '../src/analytics/wal';
import { edgeEnv, FakeAnalyticsNamespace, FakeR2, SITE_ID, siteInit, T0 } from './helpers';

const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const COMPUTER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const DAY = 86_400_000;

let ns: FakeAnalyticsNamespace;
let bucket: FakeR2;
let env: ReturnType<typeof edgeEnv>;
let sent = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  clearSiteConfigCache();
  localCounters.clear();
  ns = new FakeAnalyticsNamespace();
  store().initSite(siteInit());
  bucket = new FakeR2();
  env = { ...edgeEnv(ns), FILES: bucket as unknown as R2Bucket };
});
afterEach(() => vi.useRealTimers());

const store = () => ns.store(`site:${SITE_ID}`);
type Db = Parameters<typeof runRetention>[0];
const db = () => (store() as unknown as { db: Db }).db;
const count = (table: string) =>
  db().all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n;

const measure = (
  data: unknown,
  { path = '/', ua = PHONE, id = `vitals-${String((sent += 1)).padStart(8, '0')}` } = {},
) =>
  analyticsRoutes.fetch(
    new Request('https://t.example.com/e', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        'user-agent': ua,
        'cf-connecting-ip': '203.0.113.9',
        origin: 'https://www.example.com',
      },
      body: JSON.stringify({
        type: 'vitals',
        id,
        site: SITE_ID,
        url: `https://www.example.com${path}?gclid=secret&utm_campaign=secret&email=a@b.it`,
        ref: 'https://www.google.com/',
        vid: '11111111-1111-4111-8111-111111111111',
        sid: `s${'2'.repeat(31)}a`,
        fs: T0 - 1,
        sn: 3,
        lang: 'it',
        clk: { gclid: 'secret' },
        data,
      }),
    }),
    env,
  );

const today = {
  from: new Date(T0).toISOString().slice(0, 10),
  to: new Date(T0).toISOString().slice(0, 10),
};
const report = (range = today) => {
  const result = store().speed(range);
  if (!result.ok) throw new Error('report refused');
  return result.value;
};

describe('speed measured by the visitors', () => {
  it('reports the 75th percentile per page, phones apart from computers', async () => {
    for (const lcp of [1000, 1000, 1000, 1000, 1000, 1000, 2000, 2000, 6000, 6000])
      expect((await measure({ lcp, cls: 0.1, ttfb: 50 })).status).toBe(202);
    await measure({ lcp: 500, inp: 80, cls: 0 }, { ua: COMPUTER });
    await measure({ lcp: 3000 }, { path: '/offerta' });
    const { mobile, desktop, pages } = report();
    const home = pages[0];
    expect(pages.map((page) => page.path)).toEqual(['/', '/offerta']);
    expect(home?.mobile.loads).toBe(10);
    // Bands of 5%: the value read back is at most 2.5% off.
    expect(Math.abs((home?.mobile.lcp ?? 0) / 2000 - 1)).toBeLessThan(0.026);
    expect(Math.abs((home?.mobile.cls ?? 0) / 0.1 - 1)).toBeLessThan(0.03);
    expect(home?.mobile.inp).toBeNull();
    expect(home?.desktop).toMatchObject({ loads: 1, cls: 0, ttfb: null });
    expect(desktop.loads).toBe(1);
    expect(mobile.loads).toBe(11);
    expect(report({ from: '2020-01-01', to: '2020-01-02' }).pages).toEqual([]);
  });

  it('is not a visit and keeps nothing of the visitor', async () => {
    await measure({ lcp: 1000 });
    for (const table of ['visitors', 'sessions', 'pageviews', 'goals', 'identity_keys'])
      expect(count(table), table).toBe(0);
    expect(count('vitals_daily')).toBe(1);
    const segments = [...bucket.objects.values()].map((o) => gunzipLines<unknown>(o.body));
    const archive = JSON.stringify(await Promise.all(segments));
    expect(archive).toContain('"vitals"');
    expect(archive).not.toMatch(/secret|a@b\.it|11111111|22222222|203\.0\.113|google/);
  });

  it('counts a resent event once and refuses values nobody can have measured', async () => {
    await measure({ lcp: 1000 }, { id: 'vitals-same-id' });
    await measure({ lcp: 1000 }, { id: 'vitals-same-id' });
    expect(report().mobile.loads).toBe(1);
    for (const data of [{}, undefined, { lcp: -1 }, { lcp: 1e9 }, { lcp: '900' }, { other: 1 }])
      expect((await measure(data)).status, JSON.stringify(data)).toBe(400);
    await measure({ lcp: 1e9, ttfb: 10 });
    expect(report().mobile).toMatchObject({ loads: 1, ttfb: 10 });
  });

  it('counts the days of the site, not those of Greenwich', async () => {
    ns = new FakeAnalyticsNamespace();
    store().initSite(siteInit({ timezone: 'Pacific/Kiritimati' }));
    env = { ...edgeEnv(ns), FILES: bucket as unknown as R2Bucket };
    clearSiteConfigCache();
    await measure({ lcp: 1000 });
    const tomorrow = new Date(T0 + DAY).toISOString().slice(0, 10);
    expect(db().all(`SELECT day FROM vitals_daily`)).toEqual([{ day: tomorrow }]);
    expect(report({ from: tomorrow, to: tomorrow }).mobile.loads).toBe(1);
  });

  it('follows the retention of the site', async () => {
    await measure({ lcp: 1000 });
    await runRetention(db(), null, SITE_ID, 30, T0 + 20 * DAY);
    expect(count('vitals_daily')).toBe(1);
    await runRetention(db(), null, SITE_ID, 30, T0 + 40 * DAY);
    expect(count('vitals_daily')).toBe(0);
  });
});
