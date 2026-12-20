import type { Task } from '@amable/api-types/crm';
import { usePageChrome } from '@amable/ui';
import { Badge } from '@amable/ui/ui/badge';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Check, ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../../i18n';
import { formatDate } from '../../../lib/dates';
import { crmKeys, useCrm, useCrmMutation } from '../api/hooks';
import type { SalesTaskPage } from '../api/client';
import { ErrorNotice } from '../components/states';

const PAGE_SIZE = 50;
const automaticallyOpened = new Set<string>();

type TaskSection = 'overdue' | 'today' | 'upcoming' | 'noDue';

function localDayKey(value: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function sectionOf(task: Task, today: string, timeZone: string): TaskSection {
  if (task.due_at === null) return 'noDue';
  const day = localDayKey(Date.parse(task.due_at), timeZone);
  if (day < today) return 'overdue';
  if (day === today) return 'today';
  return 'upcoming';
}

function TaskRows({
  tasks,
  timeZone,
  onOpenTask,
  onComplete,
  completingId,
}: {
  tasks: Task[];
  timeZone: string;
  onOpenTask: (task: Task) => void;
  onComplete: (taskId: string) => void;
  completingId: string | null;
}) {
  const { t, formatLocale: locale } = useI18n();
  const today = localDayKey(Date.now(), timeZone);
  const sections = useMemo(
    () =>
      (['overdue', 'today', 'upcoming', 'noDue'] as const).map((key) => ({
        key,
        tasks: tasks.filter((task) => sectionOf(task, today, timeZone) === key),
      })),
    [tasks, today, timeZone],
  );

  return (
    <div className="space-y-5">
      {sections.map(({ key, tasks: sectionTasks }) =>
        sectionTasks.length === 0 ? null : (
          <section key={key} aria-labelledby={`sales-task-section-${key}`}>
            <h3
              id={`sales-task-section-${key}`}
              className="mb-2 flex items-center gap-2 text-sm font-semibold"
            >
              {t(`sales.tasks.${key}`)}
              <Badge variant="secondary">{sectionTasks.length}</Badge>
            </h3>
            <ul className="divide-y rounded-lg border bg-card">
              {sectionTasks.map((task) => (
                <li key={task.id} className="flex min-h-16 items-center gap-3 px-3 py-2.5">
                  <button
                    type="button"
                    className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onOpenTask(task)}
                  >
                    <span className="block break-words text-sm font-medium hover:underline">
                      {task.title}
                    </span>
                    {task.due_at === null ? null : (
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {formatDate(locale, task.due_at, true)}
                      </span>
                    )}
                  </button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`${t('sales.tasks.completed')}: ${task.title}`}
                    disabled={completingId !== null}
                    onClick={() => onComplete(task.id)}
                  >
                    <Check aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ),
      )}
    </div>
  );
}

export function SalesTasksPrompt({ salesperson }: { salesperson: boolean }) {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [page, setPage] = useState(0);
  const cursor = cursors[page];
  const tasks = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'tasks', cursor ?? 'first'],
    queryFn: () => {
      const params = { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) };
      return salesperson ? api.sales.tasks.list(params) : api.tasks.mine(params);
    },
  });
  const complete = useCrmMutation({
    mutationFn: (id: string) =>
      salesperson ? api.sales.tasks.complete(id) : api.tasks.complete(id),
    success: t('crm.tasks.complete'),
    onSuccess: () => {
      setPage(0);
      setCursors([undefined]);
    },
  });

  useEffect(() => {
    if (tasks.data === undefined || automaticallyOpened.has(slug)) return;
    automaticallyOpened.add(slug);
    if (tasks.data.total > 0) setOpen(true);
  }, [slug, tasks.data]);

  const show = () => {
    setPage(0);
    setCursors([undefined]);
    setOpen(true);
    void queryClient.invalidateQueries({
      queryKey: [...crmKeys.root(slug), 'sales', 'tasks'],
    });
  };
  const next = () => {
    const nextCursor = tasks.data?.next_cursor;
    if (nextCursor === null || nextCursor === undefined) return;
    setCursors((current) => [...current.slice(0, page + 1), nextCursor]);
    setPage((current) => current + 1);
  };
  const total = tasks.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const openTask = (task: Task) => {
    setOpen(false);
    if (task.type === 'meeting' && salesperson) {
      void navigate({ to: '/t/$tenant/sales', params: { tenant: slug } });
    } else if (task.contact_id !== null && salesperson) {
      void navigate({
        to: '/t/$tenant/sales/contacts/$contactId',
        params: { tenant: slug, contactId: task.contact_id },
        search: {
          ...(task.type === 'call' ? { task_id: task.id } : {}),
          ...(task.opportunity_id === null ? {} : { opportunity_id: task.opportunity_id }),
        },
      });
    } else if (task.contact_id !== null) {
      void navigate({
        to: '/t/$tenant/contacts/$contactId',
        params: { tenant: slug, contactId: task.contact_id },
        search: { tab: 'tasks' },
      });
    } else if (salesperson) {
      void navigate({ to: '/t/$tenant/sales/tasks', params: { tenant: slug } });
    } else {
      void navigate({ to: '/t/$tenant/tasks', params: { tenant: slug } });
    }
  };

  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={show}>
        <ListChecks aria-hidden="true" />
        <span>{t('sales.tasks.open')}</span>
        {total > 0 ? <Badge variant="secondary">{total}</Badge> : null}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[min(85dvh,48rem)] overflow-hidden sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('sales.tasks.title')}</DialogTitle>
            <DialogDescription>{t('sales.tasks.description')}</DialogDescription>
          </DialogHeader>
          <div
            className="min-h-24 overflow-y-auto pr-1"
            aria-live="polite"
            aria-busy={tasks.isPending}
          >
            {tasks.isPending ? (
              <div className="space-y-3" aria-label={t('common.loading')}>
                {[0, 1, 2].map((row) => (
                  <div key={row} className="h-14 animate-pulse rounded-lg border bg-muted/40" />
                ))}
              </div>
            ) : tasks.isError ? (
              <ErrorNotice error={tasks.error} />
            ) : (tasks.data?.data.length ?? 0) === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t('sales.tasks.empty')}
              </p>
            ) : (
              <TaskRows
                tasks={tasks.data?.data ?? []}
                timeZone={tasks.data?.time_zone ?? 'Europe/Rome'}
                onOpenTask={openTask}
                onComplete={(id) => complete.mutate(id)}
                completingId={complete.isPending ? String(complete.variables) : null}
              />
            )}
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {total > 0 ? t('sales.tasks.page', { page: page + 1, pages }) : ''}
            </span>
            <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page === 0 || tasks.isFetching}
                onClick={() => setPage((current) => Math.max(0, current - 1))}
              >
                <ChevronLeft aria-hidden="true" /> {t('common.back')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!tasks.data?.next_cursor || tasks.isFetching}
                onClick={next}
              >
                {t('common.continue')} <ChevronRight aria-hidden="true" />
              </Button>
              <Button asChild size="sm" variant="secondary">
                {salesperson ? (
                  <Link
                    to="/t/$tenant/sales/tasks"
                    params={{ tenant: slug }}
                    onClick={() => setOpen(false)}
                  >
                    {t('nav.salesTasks')}
                  </Link>
                ) : (
                  <Link
                    to="/t/$tenant/tasks"
                    params={{ tenant: slug }}
                    onClick={() => setOpen(false)}
                  >
                    {t('nav.tasks')}
                  </Link>
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function SalesTasksPage() {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const navigate = useNavigate();
  const tasks = useInfiniteQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'tasks', 'list'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.sales.tasks.list({ limit: PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) }),
    getNextPageParam: (lastPage: SalesTaskPage) => lastPage.next_cursor ?? undefined,
  });
  const complete = useCrmMutation({
    mutationFn: (id: string) => api.sales.tasks.complete(id),
    success: t('crm.tasks.complete'),
  });
  const taskPages = tasks.data?.pages ?? [];
  const allTasks = taskPages.flatMap((page) => page.data);
  const total = taskPages[0]?.total ?? 0;
  usePageChrome({ title: t('sales.tasks.title') });

  return (
    <main className="mx-auto w-full max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('sales.tasks.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{total}</p>
        </div>
        <Badge variant="secondary">{t('sales.tasks.description')}</Badge>
      </header>
      {tasks.isPending ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-14 animate-pulse rounded-lg border bg-muted/40" />
          ))}
        </div>
      ) : tasks.isError ? (
        <ErrorNotice error={tasks.error} />
      ) : allTasks.length === 0 ? (
        <p className="rounded-lg border bg-card px-5 py-12 text-center text-sm text-muted-foreground">
          {t('sales.tasks.empty')}
        </p>
      ) : (
        <TaskRows
          tasks={allTasks}
          timeZone={taskPages[0]?.time_zone ?? 'Europe/Rome'}
          onOpenTask={(task) => {
            if (task.type === 'meeting') {
              void navigate({ to: '/t/$tenant/sales', params: { tenant: slug } });
            } else if (task.contact_id !== null) {
              void navigate({
                to: '/t/$tenant/sales/contacts/$contactId',
                params: { tenant: slug, contactId: task.contact_id },
                search: {
                  ...(task.type === 'call' ? { task_id: task.id } : {}),
                  ...(task.opportunity_id === null ? {} : { opportunity_id: task.opportunity_id }),
                },
              });
            } else {
              void navigate({ to: '/t/$tenant/sales', params: { tenant: slug } });
            }
          }}
          onComplete={(id) => complete.mutate(id)}
          completingId={complete.isPending ? String(complete.variables) : null}
        />
      )}
      {tasks.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={tasks.isFetchingNextPage}
            onClick={() => void tasks.fetchNextPage()}
          >
            {tasks.isFetchingNextPage ? t('common.loading') : t('sales.contacts.more')}
          </Button>
        </div>
      ) : null}
    </main>
  );
}
