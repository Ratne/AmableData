import type { ClaimSalesPoolInput } from '@amable/api-types';
import { usePageChrome } from '@amable/ui';
import { Badge } from '@amable/ui/ui/badge';
import { Button } from '@amable/ui/ui/button';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Inbox } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { formatDate } from '../../../lib/dates';
import { crmKeys, useCrm, useCrmMutation } from '../api/hooks';
import { ErrorNotice } from '../components/states';

const PAGE_SIZE = 50;

export function SalesPoolPage() {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useCrm();
  const navigate = useNavigate();
  const tickets = useInfiniteQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'pool'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.sales.pool.list({ limit: PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });
  const claim = useCrmMutation({
    mutationFn: ({ id, version }: { id: string } & ClaimSalesPoolInput) =>
      api.sales.pool.claim(id, { version }),
    success: t('sales.pool.claimed'),
    onSuccess: (result) => {
      void navigate({
        to: '/t/$tenant/sales/contacts/$contactId',
        params: { tenant: slug, contactId: result.contact_id },
      });
    },
  });
  usePageChrome({ title: t('sales.pool.title') });

  const rows = tickets.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <main className="mx-auto w-full max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('sales.pool.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('sales.pool.total', { count: tickets.data?.pages[0]?.total ?? 0 })}
          </p>
        </div>
        <Badge variant="secondary">{t('sales.pool.anonymous')}</Badge>
      </header>

      {tickets.isPending ? (
        <div className="space-y-3" aria-label={t('common.loading')} aria-busy="true">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-20 animate-pulse rounded-lg border bg-muted/40" />
          ))}
        </div>
      ) : tickets.isError ? (
        <ErrorNotice error={tickets.error} />
      ) : rows.length === 0 ? (
        <div className="rounded-lg border bg-card px-5 py-12 text-center">
          <Inbox className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 font-medium">{t('sales.pool.empty')}</p>
        </div>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {rows.map((ticket) => (
            <li
              key={ticket.id}
              className="flex flex-col gap-3 p-4 sm:min-h-20 sm:flex-row sm:items-center"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">
                  {t(`sales.pool.source.${ticket.source_type}`)}
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">
                  {t('sales.pool.received', { date: formatDate(locale, ticket.received_at, true) })}
                  {' · '}
                  {t('sales.pool.age', { count: ticket.age_minutes })}
                </span>
              </span>
              <Button
                type="button"
                className="w-full sm:w-auto"
                disabled={claim.isPending}
                onClick={() => claim.mutate({ id: ticket.id, version: ticket.version })}
              >
                {claim.isPending ? t('common.loading') : t('sales.pool.claim')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {tickets.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            disabled={tickets.isFetchingNextPage}
            onClick={() => void tickets.fetchNextPage()}
          >
            {tickets.isFetchingNextPage ? t('common.loading') : t('sales.pool.more')}
          </Button>
        </div>
      ) : null}
    </main>
  );
}
