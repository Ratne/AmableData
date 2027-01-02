import type { CourseEntityKind, CourseTrashItem } from '@amable/api-types';
import { cn, DashboardConfirmDialog, PageBody, PageToolbar } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { ArchiveRestore } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CursorPager } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useCursorPages, useLeaveEmptyPage } from '../../../lib/cursor-pages';
import {
  COURSES_PAGE_SIZE,
  useCourseDates,
  useCoursePermissions,
  useCourses,
  useCoursesMutation,
  useTrash,
} from '../api/hooks';
import { purgeDate, purgeDue, TRASH_DAYS } from '../lib/trash';
import { ErrorNotice, SectionCard } from './common';

/**
 * Trash of the courses: deleted events and courses (tab "Cestino" of the
 * courses page) and the deleted modules and lessons of one course, each
 * restorable for 30 days after a confirmation. The server builds the list,
 * page by page: what comes back with what, and what waits for its container.
 */

interface Target {
  readonly kind: CourseEntityKind;
  readonly id: string;
  readonly title: string;
}

function useRestore() {
  const { t } = useI18n();
  const { api } = useCourses();
  const [confirming, setConfirming] = useState<Target | null>(null);
  const restore = useCoursesMutation({
    mutationFn: (target: Target): Promise<unknown> => {
      switch (target.kind) {
        case 'event':
          return api.events.restore(target.id);
        case 'course':
          return api.courses.restore(target.id);
        case 'module':
          return api.modules.restore(target.id);
        case 'lesson':
          return api.lessons.restore(target.id);
      }
    },
    success: t('courses.common.restored'),
  });
  const dialog = (
    <DashboardConfirmDialog
      open={confirming !== null}
      onOpenChange={(next) => (next ? undefined : setConfirming(null))}
      title={t('courses.trash.restoreTitle', { title: confirming?.title ?? '' })}
      description={t(`courses.trash.restoreBody.${confirming?.kind ?? 'course'}`)}
      confirmLabel={t('courses.trash.restore')}
      cancelLabel={t('common.cancel')}
      onConfirm={() => {
        if (confirming !== null) restore.mutate(confirming);
        setConfirming(null);
      }}
    />
  );
  return { ask: setConfirming, pending: restore.isPending, dialog };
}

/** One item of a trash list: title, what comes back with it, dates, "Ripristina". */
export function TrashRow({
  title,
  details,
  deletedAt,
  blocked,
  writable,
  pending,
  onRestore,
}: {
  title: string;
  details?: ReactNode;
  deletedAt: string;
  /** Why it cannot come back yet (its container is in the trash). */
  blocked?: string | null;
  writable: boolean;
  pending: boolean;
  onRestore: () => void;
}) {
  const { t } = useI18n();
  const date = useCourseDates();
  // Past the 30 days the server refuses the restore: the purge may already be under way.
  const reason = purgeDue(deletedAt) ? t('courses.trash.purging') : blocked;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border bg-background px-3 py-2">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {t('courses.trash.dates', {
            deleted: date(deletedAt),
            purge: date(purgeDate(deletedAt)),
          })}
        </span>
        {details ? <span className="text-xs text-muted-foreground">{details}</span> : null}
        {reason ? (
          <span className="text-xs text-amber-700 dark:text-amber-300">{reason}</span>
        ) : null}
      </div>
      {writable ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="cursor-pointer"
          disabled={pending || Boolean(reason)}
          onClick={onRestore}
          aria-label={t('courses.trash.restoreItem', { title })}
        >
          <ArchiveRestore aria-hidden /> {t('courses.trash.restore')}
        </Button>
      ) : null}
    </li>
  );
}

/** Details, restore order and target of an item of the trash. */
function useTrashItem() {
  const { t } = useI18n();
  return (item: CourseTrashItem): { details: string; blocked: string | null; target: Target } => {
    const parent = item.parent;
    const blocked =
      parent === null || !parent.deleted
        ? null
        : item.kind === 'lesson'
          ? t('courses.trash.moduleFirst', { module: parent.title })
          : t('courses.trash.eventFirst', { title: parent.title });
    const count = item.with_children;
    const details = {
      event: count > 0 ? t('courses.trash.eventWithCourses', { count }) : t('courses.trash.event'),
      course:
        parent === null
          ? t('courses.trash.courseNoEvent')
          : t('courses.trash.courseIn', { event: parent.title }),
      module:
        count > 0 ? t('courses.trash.moduleWithLessons', { count }) : t('courses.trash.module'),
      lesson: t('courses.trash.lessonIn', { module: parent?.title ?? '' }),
    }[item.kind];
    return { details, blocked, target: { kind: item.kind, id: item.id, title: item.title } };
  };
}

/** One page of the trash (events and courses, or the contents of a course) with its pager. */
function TrashList({ courseId, empty }: { courseId: string | null; empty: string }) {
  const { writable } = useCoursePermissions();
  const pages = useCursorPages(courseId ?? '');
  const trash = useTrash(courseId, pages.cursor);
  useLeaveEmptyPage(pages, trash);
  const restore = useRestore();
  const describe = useTrashItem();
  const items = trash.data?.data ?? [];
  return (
    <>
      {trash.error ? <ErrorNotice error={trash.error} /> : null}
      {trash.isPending ? (
        <div className="grid gap-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : null}
      {trash.data !== undefined && trash.data.total === 0 ? (
        <p
          className={
            courseId === null
              ? 'rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'
              : 'text-sm text-muted-foreground'
          }
        >
          {empty}
        </p>
      ) : null}
      {items.length > 0 ? (
        <div className="grid min-w-0 gap-1">
          <ul className={cn('grid gap-1.5', trash.isFetching && !trash.isPending && 'opacity-80')}>
            {items.map((item) => {
              const { details, blocked, target } = describe(item);
              return (
                <TrashRow
                  key={item.id}
                  title={item.title}
                  details={details}
                  deletedAt={item.deleted_at}
                  blocked={blocked}
                  writable={writable}
                  pending={restore.pending}
                  onRestore={() => restore.ask(target)}
                />
              );
            })}
          </ul>
          <CursorPager
            pages={pages}
            size={COURSES_PAGE_SIZE}
            data={trash.data}
            loading={trash.isPlaceholderData}
          />
        </div>
      ) : null}
      {restore.dialog}
    </>
  );
}

/** Tab "Cestino" of the courses page: deleted events and courses, newest first. */
export function HomeTrash() {
  const { t } = useI18n();
  return (
    <>
      <PageToolbar
        filters={
          <p className="text-sm text-muted-foreground">
            {t('courses.trash.hint', { days: TRASH_DAYS })}
          </p>
        }
      />
      <PageBody className="grid gap-4 pb-10">
        <TrashList courseId={null} empty={t('courses.trash.empty')} />
      </PageBody>
    </>
  );
}

/** Deleted modules and lessons of a course, newest first (toggle "Cestino" of the contents tab). */
export function CourseTrash({ courseId }: { courseId: string }) {
  const { t } = useI18n();
  return (
    <SectionCard title={t('courses.trash.courseTitle')} className="border-dashed">
      <div className="grid gap-2" data-testid="course-trash">
        <p className="text-xs text-muted-foreground">
          {t('courses.trash.hint', { days: TRASH_DAYS })}
        </p>
        <TrashList courseId={courseId} empty={t('courses.trash.courseEmpty')} />
      </div>
    </SectionCard>
  );
}
