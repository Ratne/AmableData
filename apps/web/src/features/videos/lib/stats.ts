import type { VideoStats } from '@amable/api-types';
import { toCsv } from '../../analytics/reports-ads/model';
import { formatTime } from './time';

type Row = Array<string | number | null>;

/** Words of the exported file, in the language of the user. */
export interface StatsCsvLabels {
  readonly total: string;
  readonly value: string;
  readonly totals: Readonly<Record<Exclude<keyof VideoStats['totals'], 'viewers_capped'>, string>>;
  readonly day: string;
  readonly second: string;
  readonly withSound: string;
  readonly silent: string;
  readonly cta: string;
  readonly views: string;
  readonly clicks: string;
  readonly clickRate: string;
  readonly avgClick: string;
  readonly moment: string;
  readonly times: string;
  readonly website: string;
  readonly device: string;
  readonly deviceName: (value: string) => string;
  readonly unknown: string;
}

const DAY_COLUMNS = ['loads', 'previews', 'plays', 'completes', 'watched_s', 'viewers'] as const;
const time = (seconds: number | null) => (seconds === null ? null : formatTime(seconds));
const rate = (value: number | null) => (value === null ? null : Number(value.toFixed(4)));

/** The aggregates of a period as one sheet: totals, days, retention, calls to action, moments, websites, devices. */
export function statsCsv(stats: VideoStats, labels: StatsCsvLabels): string {
  const { viewers_capped: _capped, ...totals } = stats.totals;
  const blocks: Row[][] = [
    [
      [labels.total, labels.value],
      ...Object.entries(totals).map(([key, value]): Row => [
        labels.totals[key as keyof typeof totals],
        key.endsWith('_rate') ? rate(value) : value,
      ]),
    ],
    [
      [labels.day, ...DAY_COLUMNS.map((key) => labels.totals[key])],
      ...stats.series.map((day): Row => [day.day, ...DAY_COLUMNS.map((key) => day[key])]),
    ],
    [
      [labels.second, labels.withSound, labels.silent],
      ...(stats.retention?.points ?? []).map((point): Row => [
        time(point.at_s),
        point.viewers,
        point.muted,
      ]),
    ],
    [
      [labels.cta, labels.second, labels.views, labels.clicks, labels.clickRate, labels.avgClick],
      ...stats.ctas.map((cta): Row => [
        cta.label,
        time(cta.start_s),
        cta.views,
        cta.clicks,
        rate(cta.click_rate),
        time(cta.avg_click_s),
      ]),
    ],
    [
      [labels.moment, labels.second, labels.times],
      ...stats.moments.map((moment): Row => [moment.name, time(moment.at_s), moment.count]),
    ],
    [
      [labels.website, labels.totals.plays],
      ...stats.domains.map((row): Row => [row.value || labels.unknown, row.plays]),
    ],
    [
      [labels.device, labels.totals.plays],
      ...stats.devices.map((row): Row => [labels.deviceName(row.value), row.plays]),
    ],
  ];
  return toCsv(
    blocks
      .filter((block) => block.length > 1)
      .flatMap((block, i) => (i === 0 ? block : [[], ...block])),
  );
}
