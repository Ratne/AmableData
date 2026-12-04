import { Button } from '@amable/ui/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@amable/ui/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@amable/ui/ui/table';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { formatDateTime } from '../../lib/dates';
import { agentErrorKey, POLICY_CLASSES, type AgentRisk } from './agent-keys';
import { devKeys, useDevelopersApi, type CallFilters, type McpCall } from './api';
import { Pill } from './components';

const outcomes = ['ok', 'denied', 'error', 'declined'] as const;
const risks = ['read', 'write', ...POLICY_CLASSES, 'secret'] as const;
const columns = ['date', 'tool', 'operation', 'risk', 'outcome', 'duration', 'ip'] as const;

export function AgentKeyActivity({ id }: { id: string }) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useDevelopersApi();
  const [filters, setFilters] = useState<Omit<CallFilters, 'cursor'>>({});
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: [...devKeys.apiKeyCalls(slug, id, filters), cursor],
    queryFn: () => api.apiKeys.calls(id, { ...filters, cursor }),
  });
  const calls = query.data?.calls ?? [];
  const next = query.data?.next_cursor ?? null;

  function filter(nextFilters: typeof filters) {
    setCursors([]);
    setFilters(nextFilters);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dev.agents.detail.activity')}</CardTitle>
        <p className="text-sm text-muted-foreground">{t('dev.agents.activity.hint')}</p>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap gap-2">
          <select
            className="cursor-pointer rounded-md border border-input bg-background px-2 py-1 text-sm"
            aria-label={t('dev.agents.activity.filterOutcome')}
            value={filters.outcome ?? ''}
            onChange={(event) =>
              filter({
                ...filters,
                outcome: (event.target.value || undefined) as McpCall['outcome'] | undefined,
              })
            }
          >
            <option value="">{t('dev.agents.activity.allOutcomes')}</option>
            {outcomes.map((outcome) => (
              <option key={outcome} value={outcome}>
                {t(`dev.agents.activity.outcome.${outcome}`)}
              </option>
            ))}
          </select>
          <select
            className="cursor-pointer rounded-md border border-input bg-background px-2 py-1 text-sm"
            aria-label={t('dev.agents.activity.filterRisk')}
            value={filters.risk_class ?? ''}
            onChange={(event) =>
              filter({
                ...filters,
                risk_class: (event.target.value || undefined) as AgentRisk | undefined,
              })
            }
          >
            <option value="">{t('dev.agents.activity.allClasses')}</option>
            {risks.map((risk) => (
              <option key={risk} value={risk}>
                {t(`risk.${risk}.label`)}
              </option>
            ))}
          </select>
        </div>
        {query.isPending ? (
          <p role="status" className="text-sm">
            {t('common.loading')}
          </p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {t(agentErrorKey(query.error))}
          </p>
        ) : calls.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('dev.agents.activity.empty')}</p>
        ) : (
          <Table className="max-lg:block">
            <TableHeader className="max-lg:sr-only">
              <TableRow>
                {columns.map((column) => (
                  <TableHead key={column}>{t(`dev.agents.activity.${column}`)}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody className="max-lg:block">
              {calls.map((call) => {
                const cells = [
                  formatDateTime(locale, call.created_at),
                  <code className="break-all text-xs">{call.tool}</code>,
                  <span className="break-all">{call.operation ?? '–'}</span>,
                  t(`risk.${call.risk_class}.label`),
                  <Pill tone={call.outcome === 'ok' ? 'success' : 'neutral'}>
                    {t(`dev.agents.activity.outcome.${call.outcome}`)}
                  </Pill>,
                  `${call.duration_ms} ms`,
                  call.ip ?? '–',
                ];
                return (
                  <TableRow key={call.id} className="max-lg:block max-lg:py-2">
                    {columns.map((column, index) => (
                      <TableCell
                        key={column}
                        className="whitespace-normal align-top max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] max-lg:gap-2"
                      >
                        <span className="text-xs text-muted-foreground lg:hidden" aria-hidden>
                          {t(`dev.agents.activity.${column}`)}
                        </span>
                        <div className="min-w-0">{cells[index]}</div>
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {(cursor !== undefined || next !== null) && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={cursor === undefined}
              onClick={() => setCursors((page) => page.slice(0, -1))}
            >
              {t('dev.agents.activity.previous')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={next === null}
              onClick={() => {
                if (next !== null) setCursors((page) => [...page, next]);
              }}
            >
              {t('dev.agents.activity.next')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
