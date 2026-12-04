import { VITALS_METRICS, type SpeedSummary, type VitalsMetric } from '@amable/api-types';
import { useParams } from '@tanstack/react-router';
import { Image, Move, MousePointerClick, Server, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { tenantRoute } from '../../../routes/tenant';
import { useSpeed } from '../api';
import { AnalyticsFrame } from '../components/analytics-layout';
import { KpiCard } from '../components/kpi-row';
import { useReportScope } from '../components/scope';
import {
  EmptyNote,
  ErrorState,
  ListSkeleton,
  Panel,
  Segmented,
  StatusPill,
} from '../components/ui';
import { useFormatters } from '../lib/format';

/** Google's thresholds: good up to the first, poor above the second. */
const LIMITS: Readonly<Record<VitalsMetric, readonly [good: number, poor: number]>> = {
  lcp: [2500, 4000],
  inp: [200, 500],
  cls: [0.1, 0.25],
  ttfb: [800, 1800],
};
const ICONS: Readonly<Record<VitalsMetric, LucideIcon>> = {
  lcp: Image,
  inp: MousePointerClick,
  cls: Move,
  ttfb: Server,
};

type Rating = 'good' | 'fair' | 'poor';
const TONES = { good: 'success', fair: 'warning', poor: 'danger' } as const;

function ratingOf(metric: VitalsMetric, value: number): Rating {
  const [good, poor] = LIMITS[metric];
  return value <= good ? 'good' : value <= poor ? 'fair' : 'poor';
}

function useVitalFormat() {
  const f = useFormatters();
  return (metric: VitalsMetric, value: number) =>
    metric === 'cls'
      ? f.number(value, 2)
      : value >= 1000
        ? `${f.number(value / 1000, 1)} s`
        : `${f.number(value)} ms`;
}

function Cards({ summary }: { summary: SpeedSummary }) {
  const { t } = useI18n();
  const format = useVitalFormat();
  return (
    <ul className="grid grid-cols-2 gap-[7px] lg:grid-cols-4">
      {VITALS_METRICS.map((metric) => {
        const value = summary[metric];
        const rating = value === null ? null : ratingOf(metric, value);
        return (
          <KpiCard
            key={metric}
            icon={ICONS[metric]}
            label={t(`analytics.speed.${metric}`)}
            hint={
              rating === null ? null : (
                <StatusPill tone={TONES[rating]}>{t(`analytics.speed.${rating}`)}</StatusPill>
              )
            }
          >
            {value === null ? '-' : format(metric, value)}
          </KpiCard>
        );
      })}
    </ul>
  );
}

function SpeedBody() {
  const { t } = useI18n();
  const f = useFormatters();
  const format = useVitalFormat();
  const { source, query } = useReportScope();
  const [device, setDevice] = useState<'mobile' | 'desktop'>('mobile');
  const speed = useSpeed(source, query);
  if (speed.error) return <ErrorState error={speed.error} />;
  if (!speed.data) return <ListSkeleton rows={8} />;
  const pages = speed.data.pages
    .filter((page) => page[device].loads > 0)
    .sort((a, b) => b[device].loads - a[device].loads);
  return (
    <>
      <Segmented
        className="self-start"
        label={t('analytics.dim.device')}
        value={device}
        onChange={setDevice}
        options={[
          { value: 'mobile', label: t('analytics.speed.mobile') },
          { value: 'desktop', label: t('analytics.speed.desktop') },
        ]}
      />
      <Cards summary={speed.data[device]} />
      <Panel title={t('analytics.speed.pages')}>
        {pages.length === 0 ? (
          <EmptyNote>{t('analytics.speed.empty')}</EmptyNote>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">{t('analytics.dim.page')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('analytics.speed.loads')}</th>
                  {VITALS_METRICS.map((metric) => (
                    <th key={metric} className="px-3 py-2 text-right font-medium uppercase">
                      {metric}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pages.map((page) => (
                  <tr key={page.path} className="border-t border-border/60">
                    <td className="max-w-72 truncate py-2 pr-3" title={page.path}>
                      {page.path}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                      {f.number(page[device].loads)}
                    </td>
                    {VITALS_METRICS.map((metric) => {
                      const value = page[device][metric];
                      return (
                        <td key={metric} className="px-3 py-2 text-right tabular-nums">
                          {value === null ? (
                            <span className="text-muted-foreground">-</span>
                          ) : (
                            <StatusPill tone={TONES[ratingOf(metric, value)]}>
                              {format(metric, value)}
                            </StatusPill>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

export function AnalyticsSpeedPage() {
  const { tenant } = useParams({ from: tenantRoute.id });
  return (
    <AnalyticsFrame
      tenant={tenant}
      tab="speed"
      showInterval={false}
      showFilters={false}
      showSegments={false}
    >
      {() => <SpeedBody />}
    </AnalyticsFrame>
  );
}
