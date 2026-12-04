import {
  VITALS_METRICS,
  type SpeedReport,
  type SpeedSummary,
  type VitalsMetric,
} from '@amable/api-types';
import type { SqlDb } from '../db/sql';
import { dayKey } from '../time';
import type { EnrichedEvent, ExtraValue } from '../types';
import type { ResolvedRange } from './query';

/**
 * Speed of the page loads, as counters: day, page, kind of device, metric and
 * band of values. No row belongs to a visitor. Bands grow by 5%, so a
 * percentile read from them is at most 2.5% off.
 */

/** Highest value believed, in ms (`cls`: score). Above it the tab was asleep, or the value made up. */
const LIMITS: Readonly<Record<VitalsMetric, number>> = {
  lcp: 120_000,
  inp: 60_000,
  cls: 100,
  ttfb: 120_000,
};
/** `cls` is a small score: counted in thousandths. */
const SCALE: Readonly<Record<VitalsMetric, number>> = { lcp: 1, inp: 1, cls: 1000, ttfb: 1 };
const STEP = Math.log(1.05);
const MAX_PAGES = 200;

const bandOf = (value: number): number => (value < 1 ? 0 : 1 + Math.floor(Math.log(value) / STEP));
const valueOf = (band: number): number => (band === 0 ? 0 : Math.exp((band - 0.5) * STEP));

/** The measures of a `vitals` event; null when there is none to believe. */
export function vitalsFromData(
  data: Readonly<Record<string, ExtraValue>> | undefined,
): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const metric of VITALS_METRICS) {
    const value = data?.[metric];
    if (typeof value === 'number' && value >= 0 && value <= LIMITS[metric]) out[metric] = value;
  }
  return Object.keys(out).length === 0 ? null : out;
}

export function recordVitals(db: SqlDb, e: EnrichedEvent, timeZone: string): boolean {
  const vitals = vitalsFromData(e.data ?? undefined);
  if (vitals === null || e.path === null) return false;
  for (const [metric, value] of Object.entries(vitals)) {
    db.run(
      `INSERT INTO vitals_daily (day, path, device, metric, band, hits) VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT (day, path, device, metric, band) DO UPDATE SET hits = hits + 1`,
      dayKey(e.ts, timeZone),
      e.path,
      e.device === 'mobile' ? 'mobile' : 'desktop',
      metric,
      bandOf(value * SCALE[metric as VitalsMetric]),
    );
  }
  return true;
}

interface BandRow {
  path: string;
  device: 'mobile' | 'desktop';
  metric: VitalsMetric;
  band: number;
  hits: number;
}

/** Value that 75% of the loads did not exceed: how Google judges a page. */
function p75(bands: ReadonlyMap<number, number>): number | null {
  let left = 0.75 * [...bands.values()].reduce((sum, hits) => sum + hits, 0);
  if (left === 0) return null;
  for (const [band, hits] of [...bands].sort(([a], [b]) => a - b)) {
    left -= hits;
    if (left <= 0) return valueOf(band);
  }
  return null;
}

function summary(rows: readonly BandRow[]): SpeedSummary {
  const out: SpeedSummary = { loads: 0, lcp: null, inp: null, cls: null, ttfb: null };
  for (const metric of VITALS_METRICS) {
    const bands = new Map<number, number>();
    for (const row of rows)
      if (row.metric === metric) bands.set(row.band, (bands.get(row.band) ?? 0) + row.hits);
    const value = p75(bands);
    out[metric] =
      value === null ? null : metric === 'cls' ? Math.round(value) / SCALE.cls : Math.round(value);
    out.loads = Math.max(
      out.loads,
      [...bands.values()].reduce((sum, hits) => sum + hits, 0),
    );
  }
  return out;
}

const byDevice = (rows: readonly BandRow[]) => ({
  mobile: summary(rows.filter((row) => row.device === 'mobile')),
  desktop: summary(rows.filter((row) => row.device === 'desktop')),
});

/** Days are those of the site: a range in another time zone covers every day it touches. */
export function speedReport(db: SqlDb, range: ResolvedRange, siteTimeZone: string): SpeedReport {
  const days = [dayKey(range.from, siteTimeZone), dayKey(range.to - 1, siteTimeZone)];
  const total = db.all<BandRow>(
    `SELECT '' AS path, device, metric, band, SUM(hits) AS hits FROM vitals_daily
     WHERE day >= ? AND day <= ? GROUP BY device, metric, band`,
    ...days,
  );
  const rows = db.all<BandRow>(
    `WITH top AS (
       SELECT path FROM vitals_daily WHERE day >= ? AND day <= ?
       GROUP BY path ORDER BY SUM(hits) DESC, path LIMIT ${String(MAX_PAGES)})
     SELECT path, device, metric, band, SUM(hits) AS hits FROM vitals_daily
     WHERE day >= ? AND day <= ? AND path IN (SELECT path FROM top)
     GROUP BY path, device, metric, band`,
    ...days,
    ...days,
  );
  const pages = new Map<string, BandRow[]>();
  for (const row of rows) {
    const list = pages.get(row.path);
    if (list === undefined) pages.set(row.path, [row]);
    else list.push(row);
  }
  return {
    ...byDevice(total),
    pages: [...pages]
      .map(([path, list]) => ({ path, ...byDevice(list) }))
      .sort((a, b) => b.mobile.loads + b.desktop.loads - (a.mobile.loads + a.desktop.loads)),
  };
}
