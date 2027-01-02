import {
  videoBucketSeconds,
  type VideoStats,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { parseJson, toIso } from '../crm/util';
import { anyVideo, DAY_MS, definitionOf, utcDay } from './model';
import { currentSources } from './sources';

interface DayRow {
  day: string;
  loads: number;
  previews: number;
  plays: number;
  completes: number;
  watched_s: number;
  muted_s: number;
  viewers: number;
  returning_viewers: number;
  viewers_capped: number;
  updated_at: number;
}

const ratio = (part: number, whole: number): number =>
  whole === 0 ? 0 : Math.min(1, Math.round((part / whole) * 10_000) / 10_000);
const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Viewing statistics of the last `days` days (UTC), today included. */
function stats(ctx: CrmContext, input: { id: string; days: number }): VideoStats {
  const video = anyVideo(ctx, input.id);
  const now = ctx.now();
  const days = Array.from({ length: input.days }, (_, i) =>
    utcDay(now - (input.days - 1 - i) * DAY_MS),
  );
  const from = days[0] ?? utcDay(now);
  const rows = ctx.db.all<DayRow>(
    `SELECT * FROM video_stats_daily WHERE video_id = ? AND day >= ? ORDER BY day`,
    video.id,
    from,
  );
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const sum = (key: keyof Omit<DayRow, 'day'>) => rows.reduce((total, row) => total + row[key], 0);
  const plays = sum('plays');
  const previews = sum('previews');
  const watched = sum('watched_s');

  const breakdown = ctx.db.all<{
    kind: string;
    value: string;
    n: number;
    clicks: number;
    click_s: number;
  }>(
    `SELECT kind, value, SUM(n) AS n, SUM(clicks) AS clicks, SUM(click_s) AS click_s
     FROM video_breakdown_daily WHERE video_id = ? AND day >= ? GROUP BY kind, value ORDER BY n DESC, value`,
    video.id,
    from,
  );
  const of = (kind: string) => breakdown.filter((row) => row.kind === kind);
  const definition = definitionOf(video);
  const missing = (kind: string, known: ReadonlyArray<{ id: string }>) =>
    of(kind).filter((row) => !known.some((item) => item.id === row.value));

  return {
    days: input.days,
    from,
    to: utcDay(now),
    totals: {
      loads: sum('loads'),
      previews,
      plays,
      completes: sum('completes'),
      watched_s: Math.round(watched),
      muted_s: Math.round(sum('muted_s')),
      avg_watch_s: plays === 0 ? 0 : round1(watched / plays),
      play_rate: ratio(plays, sum('loads')),
      unmute_rate: previews === 0 ? null : ratio(plays, previews),
      completion_rate: ratio(sum('completes'), plays),
      viewers: sum('viewers'),
      returning: sum('returning_viewers'),
      viewers_capped: rows.some((row) => row.viewers_capped === 1),
    },
    series: days.map((day) => {
      const row = byDay.get(day);
      return {
        day,
        loads: row?.loads ?? 0,
        previews: row?.previews ?? 0,
        plays: row?.plays ?? 0,
        completes: row?.completes ?? 0,
        watched_s: Math.round(row?.watched_s ?? 0),
        viewers: row?.viewers ?? 0,
      };
    }),
    retention: retention(ctx, video.id, from),
    ctas: [
      ...definition.ctas.map((cta) => ({ id: cta.id, label: cta.label, start_s: cta.start_s, removed: false })),
      ...missing('cta', definition.ctas).map((row) => ({
        id: row.value,
        label: row.value,
        start_s: null,
        removed: true,
      })),
    ].map((cta) => {
      const row = of('cta').find((r) => r.value === cta.id);
      return {
        ...cta,
        views: row?.n ?? 0,
        clicks: row?.clicks ?? 0,
        click_rate: ratio(row?.clicks ?? 0, row?.n ?? 0),
        avg_click_s: row === undefined || row.clicks === 0 ? null : round1(row.click_s / row.clicks),
      };
    }),
    moments: [
      ...definition.moments.map((m) => ({ id: m.id, name: m.name, at_s: m.at_s, removed: false })),
      ...missing('moment', definition.moments).map((row) => ({
        id: row.value,
        name: row.value,
        at_s: null,
        removed: true,
      })),
    ].map((m) => ({ ...m, count: of('moment').find((r) => r.value === m.id)?.n ?? 0 })),
    domains: of('domain')
      .slice(0, 50)
      .map((row) => ({ value: row.value, plays: row.n })),
    devices: of('device').map((row) => ({ value: row.value, plays: row.n })),
    replaced_at: ctx.db
      .all<{ retired_at: number }>(
        `SELECT retired_at FROM video_sources WHERE video_id = ? AND retired_at >= ? ORDER BY retired_at`,
        video.id,
        Date.parse(from),
      )
      .map((row) => toIso(row.retired_at)),
    updated_at: toIso(rows.reduce<number | null>((max, r) => Math.max(max ?? 0, r.updated_at), null)),
  };
}

/** Visits on each step of the version watched now: after a replacement the curve starts again. */
function retention(ctx: CrmContext, videoId: string, from: string): VideoStats['retention'] {
  const { ready } = currentSources(ctx, videoId);
  if (ready === null || ready.duration_s === null) return null;
  const rows = ctx.db.all<{ steps: string; muted_steps: string }>(
    `SELECT steps, muted_steps FROM video_retention_daily WHERE source_id = ? AND day >= ?`,
    ready.id,
    from,
  );
  if (rows.length === 0) return null;
  const total = (key: 'steps' | 'muted_steps'): number[] => {
    const out: number[] = [];
    for (const row of rows) {
      parseJson<number[]>(row[key], []).forEach((n, i) => {
        out[i] = (out[i] ?? 0) + n;
      });
    }
    return out;
  };
  const seen = total('steps');
  const muted = total('muted_steps');
  const step = videoBucketSeconds(ready.duration_s);
  return {
    duration_s: ready.duration_s,
    step_s: step,
    points: seen.map((viewers, i) => ({
      at_s: round1(i * step),
      viewers,
      muted: muted[i] ?? 0,
    })),
  };
}

export const videoStatsOps = { 'videos.stats': stats } as const;
