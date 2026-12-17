import type { CourseReport, CourseStudent } from '@amable/api-types';
import {
  cn,
  ListTable,
  PageBody,
  PageToolbar,
  type ListTableColumn,
  type ListTableSort,
} from '@amable/ui';
import { buttonVariants } from '@amable/ui/ui/button';
import { Progress } from '@amable/ui/ui/progress';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useNavigate } from '@tanstack/react-router';
import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CursorPager, SearchInput, useDebounced } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useCursorPages, useLeaveEmptyPage } from '../../../lib/cursor-pages';
import { listTableLabels } from '../../../lib/labels';
import {
  COURSES_PAGE_SIZE,
  useCourseDates,
  useCoursePermissions,
  useCourseReport,
  useCourses,
  useCourseStudents,
} from '../api/hooks';
import { barPercent, formatWatched, sharePercent, studentsFilter } from '../lib/stats';
import { ErrorNotice, Pill, StatusPill } from './common';

/**
 * Statistics of a course (spec §3): the "Studenti" tab (enrolled contacts,
 * server-side search and sort, CSV export) and the "Report" tab (per lesson,
 * how many started and completed it, average time and video reached).
 */

/** Progress bar with the percentage and the completed lessons. */
export function ProgressCell({
  percent,
  completed,
  total,
  label,
  done,
}: {
  percent: number;
  completed: number;
  total: number;
  label: string;
  done: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="grid min-w-32 gap-1">
      <div className="flex items-center gap-2">
        <Progress value={percent} aria-label={label} className="h-1.5" />
        <span className="w-10 shrink-0 text-right text-xs tabular-nums">{percent}%</span>
      </div>
      <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        {t('courses.students.lessons', { completed, total })}
        {done ? <Pill tone="success">{t('courses.students.completed')}</Pill> : null}
      </span>
    </div>
  );
}

export function StudentsTab({ courseId, back }: { courseId: string; back: ReactNode }) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const { can } = useCoursePermissions();
  const navigate = useNavigate();
  const dateTime = useCourseDates();
  const [search, setSearch] = useState('');
  const q = useDebounced(search, 250);
  const [sort, setSort] = useState<ListTableSort>({ columnId: 'last_activity', direction: 'desc' });
  const filter = studentsFilter(q, sort);
  const pages = useCursorPages(JSON.stringify(filter));
  const list = useCourseStudents(courseId, filter, pages.cursor);
  useLeaveEmptyPage(pages, list);
  const rows = list.data?.data ?? [];
  const published = list.data?.published_lessons ?? 0;
  // Names and emails leave the workspace: the server wants contacts:read and an export permission.
  const canExport = can('contacts:read') && (can('contacts:export') || can('reports:export'));

  const columns: ListTableColumn<CourseStudent>[] = [
    {
      id: 'name',
      header: t('courses.students.column.student'),
      cell: (row) => (
        <span className="grid min-w-0">
          <span className="truncate font-medium" title={row.name}>
            {row.name}
          </span>
          {row.email !== null && row.email !== row.name ? (
            <span className="truncate text-xs text-muted-foreground" title={row.email}>
              {row.email}
            </span>
          ) : null}
        </span>
      ),
      className: 'w-full max-w-0',
    },
    {
      id: 'progress',
      header: t('courses.students.column.progress'),
      cell: (row) => (
        <ProgressCell
          percent={row.percent}
          completed={row.completed_lessons}
          total={published}
          done={row.completed_at !== null}
          label={t('courses.students.progressLabel', { name: row.name })}
        />
      ),
      sortable: true,
      firstDirection: 'desc',
    },
    {
      id: 'watched',
      header: t('courses.students.column.watched'),
      cell: (row) => <span className="whitespace-nowrap">{formatWatched(row.watched_s)}</span>,
      sortable: true,
      firstDirection: 'desc',
      align: 'right',
      hideBelow: 'md',
    },
    {
      id: 'last_activity',
      header: t('courses.students.column.lastActivity'),
      cell: (row) => dateTime(row.last_activity_at),
      sortable: true,
      firstDirection: 'desc',
      hideBelow: 'lg',
      className: 'whitespace-nowrap',
    },
  ];

  return (
    <>
      <PageToolbar
        filters={
          <>
            {back}
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={t('courses.students.search')}
            />
          </>
        }
        actions={
          canExport ? (
            <a
              href={api.stats.studentsExportUrl(courseId, filter.q)}
              download
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Download className="size-3.5" aria-hidden />
              {t('courses.students.export')}
            </a>
          ) : null
        }
      />
      {list.error ? (
        <PageBody>
          <ErrorNotice error={list.error} />
        </PageBody>
      ) : (
        <ListTable<CourseStudent>
          className={cn('px-4', list.isFetching && !list.isPending && 'opacity-80')}
          rows={rows}
          getRowId={(row) => row.contact_id}
          getRowLabel={(row) => row.name}
          columns={columns}
          labels={listTableLabels(t)}
          manualSorting
          sort={sort}
          onSortChange={setSort}
          selectable={false}
          loading={list.isPending}
          onRowOpen={(row) =>
            void navigate({
              to: '/t/$tenant/contacts/$contactId',
              params: { tenant: slug, contactId: row.contact_id },
              search: { tab: 'courses' },
            })
          }
          emptyState={
            <p className="py-10 text-center text-sm text-muted-foreground">
              {filter.q === undefined
                ? t('courses.students.empty')
                : t('courses.students.emptyFiltered')}
            </p>
          }
          footer={
            <CursorPager
              pages={pages}
              size={COURSES_PAGE_SIZE}
              data={list.data}
              loading={list.isPlaceholderData}
            />
          }
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ report

function Bar({ value, total, label }: { value: number; total: number; label: string }) {
  const { t } = useI18n();
  const text = t('courses.report.barLabel', { count: value, total });
  return (
    <div className="grid gap-1" title={text}>
      <span className="flex items-center justify-between gap-2 text-xs md:hidden">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">{value}</span>
      </span>
      <div className="flex items-center gap-2">
        <Progress
          value={barPercent(value, total)}
          aria-label={`${label}: ${text}`}
          className="h-2"
        />
        <span className="hidden w-8 shrink-0 text-right text-sm tabular-nums md:inline">
          {value}
        </span>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="grid gap-0.5 rounded-lg border bg-card p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {hint === undefined ? null : <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

const REPORT_GRID =
  'grid gap-2 md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_6rem_6rem] md:items-center md:gap-4';

export function ReportTab({ courseId, back }: { courseId: string; back: ReactNode }) {
  const report = useCourseReport(courseId);
  return (
    <>
      <PageToolbar filters={back} />
      <PageBody className="grid min-w-0 gap-4 pb-10">
        {report.error ? (
          <ErrorNotice error={report.error} />
        ) : report.data === undefined ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <ReportBody report={report.data} />
        )}
      </PageBody>
    </>
  );
}

function ReportBody({ report }: { report: CourseReport }) {
  const { t } = useI18n();
  const share =
    report.students > 0 ? ` (${String(sharePercent(report.completed, report.students))}%)` : '';
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label={t('courses.report.students')}
          value={report.students}
          hint={t('courses.report.studentsHint')}
        />
        <Stat label={t('courses.report.completed')} value={`${String(report.completed)}${share}`} />
        <Stat label={t('courses.report.publishedLessons')} value={report.published_lessons} />
      </div>
      {report.students === 0 ? (
        <p className="text-sm text-muted-foreground">{t('courses.report.noStudents')}</p>
      ) : null}
      {report.lessons.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t('courses.report.empty')}
        </p>
      ) : (
        <section className="rounded-lg border bg-card" aria-label={t('courses.tab.report')}>
          <div
            className={`${REPORT_GRID} hidden border-b px-3 py-2 text-xs font-medium text-muted-foreground md:grid`}
            aria-hidden
          >
            <span>{t('courses.report.lesson')}</span>
            <span>{t('courses.report.started')}</span>
            <span>{t('courses.report.completedLesson')}</span>
            <span className="text-right">{t('courses.report.avgWatched')}</span>
            <span className="text-right" title={t('courses.report.avgPercentHint')}>
              {t('courses.report.avgPercent')}
            </span>
          </div>
          <ol className="divide-y">
            {report.lessons.map((lesson) => (
              <li key={lesson.id} className={`${REPORT_GRID} px-3 py-2.5 text-sm`}>
                <span className="grid min-w-0 gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium" title={lesson.title}>
                      {lesson.title}
                    </span>
                    {lesson.status === 'draft' ? <StatusPill status="draft" lesson /> : null}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {lesson.module_title}
                  </span>
                </span>
                <Bar
                  value={lesson.started}
                  total={report.students}
                  label={t('courses.report.started')}
                />
                <Bar
                  value={lesson.completed}
                  total={report.students}
                  label={t('courses.report.completedLesson')}
                />
                <span className="flex justify-between gap-2 text-xs md:block md:text-right md:text-sm">
                  <span className="text-muted-foreground md:sr-only">
                    {t('courses.report.avgWatched')}
                  </span>
                  <span className="tabular-nums">
                    {lesson.avg_watched_s === null ? '—' : formatWatched(lesson.avg_watched_s)}
                  </span>
                </span>
                <span className="flex justify-between gap-2 text-xs md:block md:text-right md:text-sm">
                  <span className="text-muted-foreground md:sr-only">
                    {t('courses.report.avgPercent')}
                  </span>
                  <span className="tabular-nums" title={t('courses.report.avgPercentHint')}>
                    {lesson.avg_percent === null ? '—' : `${String(lesson.avg_percent)}%`}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      <p className="text-xs text-muted-foreground">{t('courses.report.note')}</p>
    </>
  );
}
