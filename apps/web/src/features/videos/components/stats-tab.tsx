import type { VideoStats } from '@amable/api-types';
import { cn } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { ChartContainer, ChartTooltipContent, type ChartConfig } from '@amable/ui/ui/chart';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChoiceSelect, Pill, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useFormatters } from '../../analytics/lib/format';
import { downloadText } from '../../analytics/reports-ads/use-report-search';
import { formatDuration } from '../../courses/lib/videos';
import { useVideoDates, useVideoStats } from '../api/hooks';
import { statsCsv, type StatsCsvLabels } from '../lib/stats';
import { formatTime } from '../lib/time';
import { EmptyNote, ErrorNotice } from './common';

const PERIODS = [7, 30, 90] as const;
const TOTALS = [
  'loads',
  'previews',
  'plays',
  'completes',
  'watched_s',
  'muted_s',
  'avg_watch_s',
  'play_rate',
  'unmute_rate',
  'completion_rate',
  'viewers',
  'returning',
] as const satisfies ReadonlyArray<keyof VideoStats['totals']>;
/** More names than this over the curve cover each other: the lines stay, the names are in the tables. */
const MAX_NAMED_MARKERS = 8;

/** Who watched the video, how far, and what they clicked. */
export function StatsTab({ videoId, name }: { videoId: string; name: string }) {
  const { t } = useI18n();
  const { date, dateTime } = useVideoDates();
  const [days, setDays] = useState<number>(30);
  const stats = useVideoStats(videoId, days);
  const labels = useCsvLabels();
  const data = stats.data;
  const empty = data !== undefined && data.totals.loads === 0;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ChoiceSelect
          value={String(days)}
          ariaLabel={t('videos.stats.period')}
          choices={PERIODS.map((value) => ({
            value: String(value),
            label: t('videos.stats.lastDays', { days: value }),
          }))}
          onChange={(value) => setDays(Number(value))}
        />
        {data?.replaced_at.map((at) => (
          <Pill key={at} tone="info">
            {t('videos.stats.replaced', { date: date(at) })}
          </Pill>
        ))}
        <span className="flex-1" />
        {data?.updated_at == null ? null : (
          <span className="text-xs text-muted-foreground">
            {t('videos.stats.upTo', { time: dateTime(data.updated_at) })}
          </span>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="cursor-pointer"
          disabled={data === undefined || empty || stats.isPlaceholderData}
          onClick={() => {
            if (data !== undefined) {
              downloadText(
                `${name.replace(/[^\p{L}\p{N}]+/gu, '_')}_${data.from}_${data.to}.csv`,
                statsCsv(data, labels),
              );
            }
          }}
        >
          <Download aria-hidden /> {t('videos.stats.export')}
        </Button>
      </div>
      {stats.error ? <ErrorNotice error={stats.error} /> : null}
      {stats.isPending ? (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-72" />
        </div>
      ) : null}
      {empty ? <EmptyNote>{t('videos.stats.empty')}</EmptyNote> : null}
      {data === undefined || empty ? null : (
        <div
          className={cn('grid min-w-0 gap-4', stats.isPlaceholderData && 'opacity-60')}
          aria-busy={stats.isPlaceholderData}
        >
          <Totals totals={data.totals} />
          <Retention stats={data} />
          <Daily stats={data} />
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
            <CtaTable stats={data} />
            <MomentTable stats={data} />
            <Ranking
              title={t('videos.stats.websites')}
              rows={data.domains.map((row) => ({
                label: row.value || t('videos.stats.unknown'),
                plays: row.plays,
              }))}
            />
            <Ranking
              title={t('videos.stats.devices')}
              rows={data.devices.map((row) => ({
                label: labels.deviceName(row.value),
                plays: row.plays,
              }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function useCsvLabels(): StatsCsvLabels {
  const { t } = useI18n();
  return {
    total: t('videos.stats.total'),
    value: t('videos.stats.value'),
    totals: Object.fromEntries(
      // Times go in the file as seconds.
      TOTALS.map((key) => [key, `${t(`videos.stats.${key}`)}${key.endsWith('_s') ? ' (s)' : ''}`]),
    ) as StatsCsvLabels['totals'],
    day: t('videos.stats.day'),
    second: t('videos.stats.second'),
    withSound: t('videos.stats.withSound'),
    silent: t('videos.stats.silent'),
    cta: t('videos.stats.cta'),
    views: t('videos.stats.views'),
    clicks: t('videos.stats.clicks'),
    clickRate: t('videos.stats.clickRate'),
    avgClick: t('videos.stats.avgClick'),
    moment: t('videos.stats.moment'),
    times: t('videos.stats.times'),
    website: t('videos.stats.website'),
    device: t('videos.stats.device'),
    deviceName: (value) =>
      value === 'desktop' || value === 'mobile' || value === 'tablet'
        ? t(`videos.device.${value}`)
        : t('videos.stats.unknown'),
    unknown: t('videos.stats.unknown'),
  };
}

function Totals({ totals }: { totals: VideoStats['totals'] }) {
  const { t } = useI18n();
  const f = useFormatters();
  const cards: ReadonlyArray<readonly [label: string, value: string, note: string]> = [
    [
      t('videos.stats.plays'),
      f.number(totals.plays),
      `${t('videos.stats.loads')}: ${f.number(totals.loads)}`,
    ],
    [t('videos.stats.play_rate'), f.percent(totals.play_rate), t('videos.stats.playRateNote')],
    [
      t('videos.stats.unmute_rate'),
      totals.unmute_rate === null ? '–' : f.percent(totals.unmute_rate),
      `${t('videos.stats.previews')}: ${f.number(totals.previews)}`,
    ],
    [
      t('videos.stats.avg_watch_s'),
      formatDuration(Math.round(totals.avg_watch_s)),
      t('videos.stats.avgWatchNote'),
    ],
    [
      t('videos.stats.completion_rate'),
      f.percent(totals.completion_rate),
      `${t('videos.stats.completes')}: ${f.number(totals.completes)}`,
    ],
    [
      t('videos.stats.viewers'),
      `${totals.viewers_capped ? '≥ ' : ''}${f.number(totals.viewers)}`,
      `${t('videos.stats.returning')}: ${f.number(totals.returning)}`,
    ],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {cards.map(([label, value, note]) => (
        <div key={label} className="grid min-w-0 content-start gap-1 rounded-xl border bg-card p-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold">{value}</dd>
          <dd className="text-xs text-muted-foreground">{note}</dd>
        </div>
      ))}
    </dl>
  );
}

const CHART = 'aspect-auto h-[280px] w-full';
const AXIS = { tickLine: false, axisLine: false, tickMargin: 8 } as const;

function Retention({ stats }: { stats: VideoStats }) {
  const { t } = useI18n();
  const f = useFormatters();
  const { retention } = stats;
  const config = {
    viewers: { label: t('videos.stats.withSound'), color: 'var(--chart-1)' },
    muted: { label: t('videos.stats.silent'), color: 'var(--chart-3)' },
  } satisfies ChartConfig;
  const markers = [
    ...stats.ctas.map((cta) => ({ id: cta.id, name: cta.label, at: cta.start_s, cta: true })),
    ...stats.moments.map((moment) => ({
      id: moment.id,
      name: moment.name,
      at: moment.at_s,
      cta: false,
    })),
  ].flatMap(({ at, ...marker }) =>
    at === null || retention === null || at >= retention.duration_s ? [] : [{ ...marker, at }],
  );
  markers.sort((a, b) => a.at - b.at);
  return (
    <SectionCard title={t('videos.stats.retention')}>
      {retention === null || retention.points.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('videos.stats.noRetention')}</p>
      ) : (
        <div className="grid min-w-0 gap-2">
          <ChartContainer config={config} className={CHART}>
            <LineChart
              data={[...retention.points]}
              margin={{ top: markers.length === 0 ? 12 : 44, right: 16, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} />
              <XAxis
                {...AXIS}
                dataKey="at_s"
                type="number"
                domain={[0, retention.duration_s]}
                tickCount={6}
                tickFormatter={(second: number) => formatDuration(second)}
              />
              <YAxis {...AXIS} width={44} allowDecimals={false} tickFormatter={f.compact} />
              <Tooltip
                content={
                  <ChartTooltipContent
                    indicator="line"
                    labelFormatter={(_label, payload) =>
                      formatDuration(
                        (payload[0]?.payload as { at_s?: number } | undefined)?.at_s ?? 0,
                      )
                    }
                  />
                }
              />
              <Legend formatter={(key: string) => legendText(config, key)} />
              {markers.map((marker, index) => (
                <ReferenceLine
                  key={marker.id}
                  x={marker.at}
                  stroke="var(--muted-foreground)"
                  strokeDasharray={marker.cta ? undefined : '2 3'}
                  label={
                    markers.length > MAX_NAMED_MARKERS
                      ? undefined
                      : {
                          value: short(marker.name),
                          position: 'top',
                          // Names close to each other go on three lines.
                          dy: -(index % 3) * 13,
                          fill: 'var(--muted-foreground)',
                          fontSize: 11,
                        }
                  }
                />
              ))}
              <Line
                type="monotone"
                dataKey="viewers"
                stroke="var(--color-viewers)"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="muted"
                stroke="var(--color-muted)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ChartContainer>
          <p className="text-xs text-muted-foreground">
            {t(markers.length === 0 ? 'videos.stats.retentionNote' : 'videos.stats.markersNote')}
          </p>
          <ChartData
            head={[t('videos.stats.second'), t('videos.stats.withSound'), t('videos.stats.silent')]}
            rows={retention.points.map((point) => [
              formatDuration(point.at_s),
              f.number(point.viewers),
              f.number(point.muted),
            ])}
          />
        </div>
      )}
    </SectionCard>
  );
}

const short = (name: string) => (name.length > 18 ? `${name.slice(0, 17)}…` : name);
/** Names wear the text colour: the mark beside them carries the series. */
const legendText = (config: ChartConfig, key: string) => (
  <span className="text-foreground">{config[key]?.label ?? key}</span>
);

function Daily({ stats }: { stats: VideoStats }) {
  const { t, formatLocale } = useI18n();
  const f = useFormatters();
  const config = {
    loads: { label: t('videos.stats.loads'), color: 'var(--chart-2)' },
    plays: { label: t('videos.stats.plays'), color: 'var(--chart-1)' },
  } satisfies ChartConfig;
  const format = new Intl.DateTimeFormat(formatLocale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const dayLabel = (day: string) => format.format(Date.parse(day));
  const lastDays = stats.series[Math.floor(stats.series.length * 0.9)]?.day ?? '';
  return (
    <SectionCard title={t('videos.stats.daily')}>
      <div className="grid min-w-0 gap-2">
        <ChartContainer config={config} className={CHART}>
          <LineChart
            data={[...stats.series]}
            margin={{
              top: stats.replaced_at.length === 0 ? 12 : 20,
              right: 16,
              left: 0,
              bottom: 0,
            }}
          >
            <CartesianGrid vertical={false} />
            <XAxis {...AXIS} dataKey="day" minTickGap={24} tickFormatter={dayLabel} />
            <YAxis {...AXIS} width={44} allowDecimals={false} tickFormatter={f.compact} />
            <Tooltip
              content={
                <ChartTooltipContent
                  indicator="line"
                  labelFormatter={(_label, payload) =>
                    dayLabel((payload[0]?.payload as { day?: string } | undefined)?.day ?? '')
                  }
                />
              }
            />
            <Legend formatter={(key: string) => legendText(config, key)} />
            {[...new Set(stats.replaced_at.map((at) => at.slice(0, 10)))].map((day) => (
              <ReferenceLine
                key={day}
                x={day}
                stroke="var(--muted-foreground)"
                label={{
                  value: t('videos.stats.newFile'),
                  // In the last days the text would leave the chart.
                  position: day > lastDays ? 'insideTopRight' : 'top',
                  fill: 'var(--muted-foreground)',
                  fontSize: 11,
                }}
              />
            ))}
            <Line
              type="monotone"
              dataKey="loads"
              stroke="var(--color-loads)"
              strokeWidth={2}
              dot={false}
            />
            <Line
              type="monotone"
              dataKey="plays"
              stroke="var(--color-plays)"
              strokeWidth={2}
              dot={false}
            />
          </LineChart>
        </ChartContainer>
        <ChartData
          head={[
            t('videos.stats.day'),
            t('videos.stats.loads'),
            t('videos.stats.previews'),
            t('videos.stats.plays'),
            t('videos.stats.completes'),
            t('videos.stats.viewers'),
          ]}
          rows={stats.series.map((day) => [
            dayLabel(day.day),
            f.number(day.loads),
            f.number(day.previews),
            f.number(day.plays),
            f.number(day.completes),
            f.number(day.viewers),
          ])}
        />
      </div>
    </SectionCard>
  );
}

/** Same numbers as the chart above, readable without a pointer. */
function ChartData(props: { head: readonly string[]; rows: ReadonlyArray<readonly string[]> }) {
  const { t } = useI18n();
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">
        {t('videos.stats.showData')}
      </summary>
      <div className="mt-2 max-h-72 overflow-auto rounded-md border">
        <DataTable {...props} />
      </div>
    </details>
  );
}

/** First column text, the others numbers. */
function DataTable({
  head,
  rows,
}: {
  head: readonly string[];
  rows: ReadonlyArray<readonly ReactNode[]>;
}) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b text-xs text-muted-foreground">
          {head.map((label, i) => (
            <th
              key={label}
              scope="col"
              className={cn('px-2 py-1.5 font-medium', i === 0 ? 'text-left' : 'text-right')}
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index} className="border-b last:border-0">
            {row.map((value, i) => (
              <td
                key={i}
                className={cn(
                  'px-2 py-1.5',
                  i === 0 ? 'text-left break-words' : 'text-right whitespace-nowrap tabular-nums',
                )}
              >
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Name of a call to action or moment: when it starts, or that it is no longer there. */
function ItemName({ name, at, removed }: { name: string; at: number | null; removed: boolean }) {
  const { t } = useI18n();
  return (
    <span className="grid gap-0.5">
      {removed ? null : <span className="font-medium">{name}</span>}
      <span className="text-xs text-muted-foreground">
        {removed ? t('videos.stats.removed', { id: name }) : at === null ? null : formatTime(at)}
      </span>
    </span>
  );
}

function CtaTable({ stats }: { stats: VideoStats }) {
  const { t } = useI18n();
  const f = useFormatters();
  return (
    <SectionCard title={t('videos.cta.title')}>
      {stats.ctas.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('videos.stats.noCtas')}</p>
      ) : (
        <div className="overflow-x-auto">
          <DataTable
            head={[
              t('videos.stats.cta'),
              t('videos.stats.views'),
              t('videos.stats.clicks'),
              t('videos.stats.clickRate'),
              t('videos.stats.avgClick'),
            ]}
            rows={stats.ctas.map((cta) => [
              <ItemName key="name" name={cta.label} at={cta.start_s} removed={cta.removed} />,
              f.number(cta.views),
              f.number(cta.clicks),
              f.percent(cta.click_rate),
              cta.avg_click_s === null ? '–' : formatDuration(cta.avg_click_s),
            ])}
          />
        </div>
      )}
    </SectionCard>
  );
}

function MomentTable({ stats }: { stats: VideoStats }) {
  const { t } = useI18n();
  const f = useFormatters();
  return (
    <SectionCard title={t('videos.moments.title')}>
      {stats.moments.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('videos.stats.noMoments')}</p>
      ) : (
        <DataTable
          head={[t('videos.stats.moment'), t('videos.stats.times')]}
          rows={stats.moments.map((moment) => [
            <ItemName key="name" name={moment.name} at={moment.at_s} removed={moment.removed} />,
            f.number(moment.count),
          ])}
        />
      )}
    </SectionCard>
  );
}

/** Plays by website or device, with each share of the total as a bar. */
function Ranking({
  title,
  rows,
}: {
  title: string;
  rows: ReadonlyArray<{ label: string; plays: number }>;
}) {
  const { t } = useI18n();
  const f = useFormatters();
  const total = rows.reduce((sum, row) => sum + row.plays, 0);
  return (
    <SectionCard title={title}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('videos.stats.noData')}</p>
      ) : (
        <ul className="grid max-h-80 gap-2.5 overflow-y-auto text-sm">
          {rows.map((row) => (
            <li key={row.label} className="grid gap-1">
              <span className="flex justify-between gap-2">
                <span className="min-w-0 truncate" title={row.label}>
                  {row.label}
                </span>
                <span className="shrink-0 tabular-nums">
                  {f.number(row.plays)}{' '}
                  <span className="text-muted-foreground">
                    · {f.percent(total === 0 ? 0 : row.plays / total, 0)}
                  </span>
                </span>
              </span>
              <span className="h-1.5 rounded-full bg-muted">
                <span
                  className="block h-1.5 rounded-full bg-(--chart-1)"
                  style={{ width: `${String(total === 0 ? 0 : (row.plays / total) * 100)}%` }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
