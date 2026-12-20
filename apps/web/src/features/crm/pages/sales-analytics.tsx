import { Badge } from '@amable/ui/ui/badge';
import { Button } from '@amable/ui/ui/button';
import { addDays, dateKey, localDateOf, parseDateKey, zonedToUtc } from '@amable/booking';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useI18n } from '../../../i18n';
import { crmKeys, useCrm, useDirectory, usePermissions } from '../api/hooks';
import { ErrorNotice } from '../components/states';
import { usePageChrome } from '@amable/ui';

function dateInputValue(date: Date, timeZone: string): string {
  return dateKey(localDateOf(date.getTime(), timeZone));
}

function asIsoStart(date: string, timeZone: string): string {
  const parsed = parseDateKey(date);
  return parsed === null ? '' : new Date(zonedToUtc(parsed, 0, timeZone)).toISOString();
}

function asIsoEndExclusive(date: string, timeZone: string): string {
  const parsed = parseDateKey(date);
  return parsed === null ? '' : new Date(zonedToUtc(addDays(parsed, 1), 0, timeZone)).toISOString();
}

function percentage(value: number | null): string {
  return value === null
    ? 'n.d.'
    : `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

function duration(seconds: number | null): string {
  if (seconds === null) return 'n.d.';
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${Math.floor((seconds % 3_600) / 60)}m`;
  return minutes === 0 ? `${remainder}s` : `${minutes}m ${remainder}s`;
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <article className="min-w-0 rounded-lg border bg-card p-4 sm:p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
      {detail ? <p className="mt-1 text-xs text-muted-foreground">{detail}</p> : null}
    </article>
  );
}

type CallOutcome = 'answered' | 'callback' | 'no_answer' | 'voicemail' | 'busy' | 'invalid_number';

function outcomeLabel(outcome: CallOutcome, t: ReturnType<typeof useI18n>['t']): string {
  switch (outcome) {
    case 'answered':
      return t('sales.call.outcome.answered');
    case 'callback':
      return t('sales.call.outcome.callback');
    case 'no_answer':
      return t('sales.call.outcome.no_answer');
    case 'voicemail':
      return t('sales.call.outcome.voicemail');
    case 'busy':
      return t('sales.call.outcome.busy');
    case 'invalid_number':
      return t('sales.call.outcome.invalid_number');
  }
}

export function SalesAnalyticsPage() {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const { nameOf } = useDirectory();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rangeInitialized, setRangeInitialized] = useState(false);
  const [cohortDays, setCohortDays] = useState(30);
  const [sellerId, setSellerId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState(1);
  const settings = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'settings'],
    queryFn: () => api.sales.settings.get(),
  });
  const timeZone = settings.data?.time_zone ?? 'Europe/Rome';
  useEffect(() => {
    if (rangeInitialized || (!settings.isSuccess && !settings.isError)) return;
    const today = dateInputValue(new Date(), timeZone);
    const parsedToday = parseDateKey(today);
    if (parsedToday === null) return;
    setFrom(dateKey(addDays(parsedToday, -6)));
    setTo(today);
    setRangeInitialized(true);
  }, [rangeInitialized, settings.isError, settings.isSuccess, timeZone]);
  const validRange = parseDateKey(from) !== null && parseDateKey(to) !== null && from <= to;
  const fromIso = validRange ? asIsoStart(from, timeZone) : '';
  const toIso = validRange ? asIsoEndExclusive(to, timeZone) : '';
  const report = useQuery({
    queryKey: [
      ...crmKeys.root(slug),
      'sales',
      'analytics',
      from,
      to,
      cohortDays,
      sellerId,
      groupId,
    ],
    queryFn: () =>
      api.sales.analytics.summary({
        from: fromIso,
        to: toIso,
        cohort_days: cohortDays,
        ...(sellerId === '' ? {} : { seller_id: sellerId }),
        ...(groupId === '' ? {} : { group_id: groupId }),
      }),
    enabled: validRange,
  });
  const groups = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'groups'],
    queryFn: () => api.sales.groups.list(),
  });
  const members = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'members'],
    queryFn: () => api.sales.members.list(),
    enabled: can('sales:report'),
  });
  const callParams = {
    from: fromIso,
    to: toIso,
    page,
    per_page: 25,
    ...(sellerId === '' ? {} : { seller_id: sellerId }),
    ...(groupId === '' ? {} : { group_id: groupId }),
    ...(outcome === '' ? {} : { outcome: outcome as CallOutcome }),
  };
  const calls = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'analytics', 'calls', callParams],
    queryFn: () => api.sales.analytics.calls(callParams),
    enabled: validRange,
  });
  usePageChrome({ title: t('sales.analytics.title') });
  const data = report.data;

  return (
    <main className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('sales.analytics.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {data
              ? t('sales.analytics.timeZone', { zone: data.time_zone })
              : t('sales.analytics.description')}
          </p>
        </div>
        {data ? (
          <Badge variant="secondary">
            {t('sales.analytics.window', { days: data.conversion.cohort_days })}
          </Badge>
        ) : null}
      </header>

      <form
        className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4"
        onSubmit={(event) => event.preventDefault()}
      >
        <div className="grid gap-1.5">
          <label htmlFor="sales-analytics-from" className="text-sm font-medium">
            {t('sales.analytics.from')}
          </label>
          <input
            id="sales-analytics-from"
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="sales-analytics-to" className="text-sm font-medium">
            {t('sales.analytics.to')}
          </label>
          <input
            id="sales-analytics-to"
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="sales-analytics-cohort" className="text-sm font-medium">
            {t('sales.analytics.cohortWindow')}
          </label>
          <select
            id="sales-analytics-cohort"
            value={cohortDays}
            onChange={(event) => setCohortDays(Number(event.target.value))}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          >
            {[7, 14, 30, 60, 90].map((days) => (
              <option key={days} value={days}>
                {t('sales.analytics.window', { days })}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="sales-analytics-group" className="text-sm font-medium">
            {t('sales.analytics.group')}
          </label>
          <select
            id="sales-analytics-group"
            value={groupId}
            onChange={(event) => {
              setGroupId(event.target.value);
              setPage(1);
            }}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{t('sales.analytics.allGroups')}</option>
            {(groups.data?.data ?? []).map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="sales-analytics-seller" className="text-sm font-medium">
            {t('sales.analytics.seller')}
          </label>
          <select
            id="sales-analytics-seller"
            value={sellerId}
            onChange={(event) => {
              setSellerId(event.target.value);
              setPage(1);
            }}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{t('sales.analytics.allSellers')}</option>
            {(members.data?.data ?? []).map((member) => (
              <option key={member.id} value={member.id}>
                {member.name ?? member.id}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="sales-analytics-outcome" className="text-sm font-medium">
            {t('sales.analytics.outcome')}
          </label>
          <select
            id="sales-analytics-outcome"
            value={outcome}
            onChange={(event) => {
              setOutcome(event.target.value);
              setPage(1);
            }}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{t('sales.analytics.allOutcomes')}</option>
            {(
              ['answered', 'callback', 'no_answer', 'voicemail', 'busy', 'invalid_number'] as const
            ).map((value) => (
              <option key={value} value={value}>
                {outcomeLabel(value, t)}
              </option>
            ))}
          </select>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={report.isFetching}
          onClick={() => void report.refetch()}
        >
          {report.isFetching ? t('common.loading') : t('sales.analytics.refresh')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!validRange || calls.isPending}
          onClick={() =>
            window.location.assign(
              api.sales.analytics.callsCsvUrl({
                ...callParams,
                page: 1,
                per_page: 200,
              }),
            )
          }
        >
          {t('sales.analytics.exportCalls')}
        </Button>
      </form>

      {!validRange ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          {t('sales.analytics.invalidRange')}
        </p>
      ) : report.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className="h-28 animate-pulse rounded-lg border bg-muted/40" />
          ))}
        </div>
      ) : report.isError ? (
        <ErrorNotice error={report.error} />
      ) : data ? (
        <>
          <section aria-labelledby="sales-analytics-activity" className="space-y-3">
            <h2 id="sales-analytics-activity" className="text-lg font-semibold">
              {t('sales.analytics.activity')}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Metric
                label={t('sales.analytics.attempts')}
                value={data.activity.attempts.toLocaleString()}
              />
              <Metric
                label={t('sales.analytics.answered')}
                value={data.activity.answered.toLocaleString()}
                detail={t('sales.analytics.responseRate', {
                  rate: percentage(data.activity.response_rate),
                })}
              />
              <Metric
                label={t('sales.analytics.averageTalk')}
                value={duration(data.activity.duration_seconds_average)}
                detail={t('sales.analytics.durationCoverage', {
                  count: data.activity.durations,
                  missing: data.activity.duration_missing,
                })}
              />
              <Metric
                label={t('sales.analytics.totalTalk')}
                value={duration(data.activity.duration_seconds_total)}
              />
              <Metric
                label={t('sales.analytics.assignmentToFirstCall')}
                value={duration(data.activity.first_call_after_assignment.average_seconds)}
                detail={t('sales.analytics.assignmentCallCount', {
                  count: data.activity.first_call_after_assignment.count,
                })}
              />
              <Metric
                label={t('sales.analytics.won')}
                value={data.won_opportunities.toLocaleString()}
              />
            </div>
          </section>
          <section aria-labelledby="sales-analytics-conversion" className="space-y-3">
            <h2 id="sales-analytics-conversion" className="text-lg font-semibold">
              {t('sales.analytics.conversion')}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Metric
                label={t('sales.analytics.firstCalls')}
                value={data.conversion.contacts.toLocaleString()}
                detail={t('sales.analytics.cohortDetail', { days: data.conversion.cohort_days })}
              />
              <Metric
                label={t('sales.analytics.newCustomers')}
                value={data.conversion.converted.toLocaleString()}
                detail={t('sales.analytics.conversionRate', {
                  rate: percentage(data.conversion.conversion_rate),
                })}
              />
              <Metric
                label={t('sales.analytics.matureConversion')}
                value={data.conversion.mature_contacts.toLocaleString()}
                detail={t('sales.analytics.matureCustomers', {
                  count: data.conversion.mature_converted,
                  rate: percentage(data.conversion.mature_conversion_rate),
                })}
              />
              <Metric
                label={t('sales.analytics.newCustomersInPeriod')}
                value={data.conversion.new_customers.toLocaleString()}
              />
              <Metric
                label={t('sales.analytics.averageLeadToCustomer')}
                value={duration(data.conversion.lead_to_customer.average_seconds)}
                detail={t('sales.analytics.leadToCustomerCoverage', {
                  count: data.conversion.lead_to_customer.measured,
                  missing: data.conversion.lead_to_customer.origin_missing,
                })}
              />
            </div>
          </section>
          <section aria-labelledby="sales-analytics-call-detail" className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 id="sales-analytics-call-detail" className="text-lg font-semibold">
                  {t('sales.analytics.callDetail')}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {calls.data
                    ? t('sales.analytics.callTotal', { count: calls.data.total })
                    : t('sales.analytics.detailDescription')}
                </p>
              </div>
              {calls.data ? (
                <p className="text-sm text-muted-foreground">
                  {t('sales.analytics.page', {
                    page: calls.data.page,
                    pages: Math.max(1, Math.ceil(calls.data.total / calls.data.per_page)),
                  })}
                </p>
              ) : null}
            </div>
            {calls.isPending ? (
              <div className="h-48 animate-pulse rounded-lg border bg-muted/40" aria-busy="true" />
            ) : calls.isError ? (
              <ErrorNotice error={calls.error} />
            ) : calls.data ? (
              <div className="overflow-hidden rounded-lg border bg-card">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] text-sm">
                    <thead className="bg-muted/40 text-left text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">{t('sales.analytics.callDate')}</th>
                        <th className="px-4 py-3 font-medium">{t('nav.contacts')}</th>
                        <th className="px-4 py-3 font-medium">{t('sales.analytics.seller')}</th>
                        <th className="px-4 py-3 font-medium">{t('sales.analytics.outcome')}</th>
                        <th className="px-4 py-3 text-right font-medium">
                          {t('sales.analytics.duration')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {calls.data.data.map((call) => (
                        <tr key={call.id}>
                          <td className="whitespace-nowrap px-4 py-3">
                            {new Intl.DateTimeFormat(undefined, {
                              timeZone: data.time_zone,
                              dateStyle: 'short',
                              timeStyle: 'short',
                            }).format(new Date(call.started_at))}
                          </td>
                          <td className="px-4 py-3 font-medium">{call.contact_name}</td>
                          <td className="px-4 py-3">{nameOf(call.seller_id)}</td>
                          <td className="px-4 py-3">{outcomeLabel(call.outcome, t)}</td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {call.duration_seconds === null
                              ? 'n.d.'
                              : `${call.duration_seconds.toLocaleString()} s`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {calls.data.total === 0 ? (
                  <p className="p-4 text-sm text-muted-foreground">{t('sales.call.empty')}</p>
                ) : null}
                <div className="flex items-center justify-between border-t px-4 py-3">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page <= 1 || calls.isFetching}
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                  >
                    {t('sales.analytics.previous')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page * calls.data.per_page >= calls.data.total || calls.isFetching}
                    onClick={() => setPage((current) => current + 1)}
                  >
                    {t('sales.analytics.next')}
                  </Button>
                </div>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </main>
  );
}
