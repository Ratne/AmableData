import type { Course, CourseEvent, CourseStatus } from '@amable/api-types';
import {
  cn,
  DashboardButton,
  DashboardConfirmDialog,
  DashboardFilterMenu,
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuTrigger,
  ListTable,
  PageBody,
  PageToolbar,
  toast,
  usePageChrome,
  type ListTableColumn,
  type ListTableRowAction,
} from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { CursorPager, SearchInput, useDebounced } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useCursorPages, useLeaveEmptyPage } from '../../../lib/cursor-pages';
import { listTableLabels } from '../../../lib/labels';
import {
  courseKeys,
  COURSES_PAGE_SIZE,
  errorMessage,
  useCourseDates,
  useCourseList,
  useCoursePermissions,
  useCourses,
  useCoursesMutation,
  useEventCourses,
  useEvents,
  useMediaBase,
  useOrderedIds,
} from '../api/hooks';
import { coverInputValue } from '../lib/media';
import { AccessBadges, ErrorNotice, StatusPill } from '../components/common';
import { NewCourseDialog } from '../components/course-dialogs';
import { EventDialog } from '../components/entity-dialogs';
import { SortableList } from '../components/sortable-list';
import { PortalTab } from '../components/portal-settings';
import { HomeTrash } from '../components/trash';
import type { CoursesTab } from '../routes';

export function CoursesHomePage() {
  const { t } = useI18n();
  const { slug } = useCourses();
  const navigate = useNavigate();
  const search: { tab?: 'events' | 'portal' | 'trash' } = useSearch({ strict: false });
  const tab: CoursesTab = search.tab ?? 'courses';
  usePageChrome({
    title: t('nav.courses'),
    tabs: [
      { value: 'courses', label: t('courses.tab.courses') },
      { value: 'events', label: t('courses.tab.events') },
      { value: 'portal', label: t('courses.tab.portal') },
      { value: 'trash', label: t('courses.tab.trash') },
    ],
    tab,
    onTabChange: (value) =>
      void navigate({
        to: '/t/$tenant/courses',
        params: { tenant: slug },
        search: value === 'events' || value === 'portal' || value === 'trash' ? { tab: value } : {},
      }),
  });
  if (tab === 'trash') return <HomeTrash />;
  if (tab === 'portal') return <PortalTab />;
  return tab === 'events' ? <EventsTab /> : <CoursesListTab />;
}

/** Undo for a delete: the item goes back from the trash. */
function deletedToast(message: string, undoLabel: string, undo: () => void) {
  toast.success(message, { action: { label: undoLabel, onClick: undo } });
}

// ------------------------------------------------------------------ courses

type EventFilter = 'all' | 'none' | (string & {});
type StatusFilter = 'all' | CourseStatus;

function CoursesListTab() {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const { writable } = useCoursePermissions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const dateTime = useCourseDates();
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [creating, setCreating] = useState(false);
  const events = useEvents();
  const eventTitles = useMemo(
    () => new Map((events.data?.items ?? []).map((event) => [event.id, event.title])),
    [events.data],
  );
  const filter = {
    ...(eventFilter === 'all' ? {} : { event_id: eventFilter }),
    ...(status === 'all' ? {} : { status }),
    ...(q === '' ? {} : { q }),
  };
  const pages = useCursorPages(JSON.stringify(filter));
  const list = useCourseList(filter, pages.cursor);
  useLeaveEmptyPage(pages, list);
  const rows = list.data?.data ?? [];
  const restore = useCoursesMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => api.courses.restore(id))),
    success: t('courses.course.restored'),
  });
  const open = (course: Course, tab?: 'settings') =>
    void navigate({
      to: '/t/$tenant/courses/$courseId',
      params: { tenant: slug, courseId: course.id },
      search: tab === undefined ? {} : { tab },
    });

  const columns: ListTableColumn<Course>[] = [
    {
      id: 'title',
      header: t('courses.field.title'),
      cell: (course) => (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium" title={course.title}>
            {course.title}
          </span>
          <AccessBadges access={course.access} compact />
        </span>
      ),
      // A cell with no width of its own takes the rest of the row and cuts long titles
      // (a table cell otherwise grows to the whole title and the list overflows on phones).
      className: 'w-full max-w-0',
    },
    {
      id: 'event',
      header: t('courses.field.event'),
      cell: (course) => (
        <span className="block max-w-48 truncate text-sm">
          {course.event_id === null
            ? t('courses.event.none')
            : (eventTitles.get(course.event_id) ?? '…')}
        </span>
      ),
      hideBelow: 'md',
    },
    {
      id: 'status',
      header: t('courses.field.status'),
      cell: (course) => <StatusPill status={course.status} />,
    },
    {
      id: 'modules',
      header: t('courses.field.modules'),
      cell: (course) => course.module_count,
      align: 'right',
      hideBelow: 'lg',
    },
    {
      id: 'lessons',
      header: t('courses.field.lessons'),
      cell: (course) => (
        <span
          title={t('courses.course.publishedLessons', { count: course.published_lesson_count })}
        >
          {course.lesson_count}
        </span>
      ),
      align: 'right',
      hideBelow: 'md',
    },
    {
      id: 'updated',
      header: t('courses.field.updated'),
      cell: (course) => dateTime(course.updated_at),
      hideBelow: 'lg',
      className: 'whitespace-nowrap',
    },
  ];

  const rowActions = (course: Course): ListTableRowAction<Course>[] => [
    { id: 'open', label: t('courses.action.open'), icon: Eye, onSelect: () => open(course) },
    {
      id: 'settings',
      label: t('courses.tab.settings'),
      icon: Settings,
      onSelect: () => open(course, 'settings'),
    },
  ];

  return (
    <>
      <PageToolbar
        filters={
          <>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={t('courses.list.search')}
            />
            <DashboardFilterMenu
              label={t('courses.field.event')}
              value={eventFilter}
              onValueChange={(value) => setEventFilter(value)}
              options={[
                { value: 'all', label: t('courses.filter.allEvents') },
                { value: 'none', label: t('courses.event.none') },
                ...(events.data?.items ?? []).map((event) => ({
                  value: event.id,
                  label: event.title,
                })),
              ]}
            />
            <DashboardFilterMenu
              label={t('courses.field.status')}
              value={status}
              onValueChange={(value) => setStatus(value as StatusFilter)}
              options={(['all', 'draft', 'published'] as const).map((value) => ({
                value,
                label:
                  value === 'all' ? t('courses.filter.allStatuses') : t(`courses.status.${value}`),
              }))}
            />
          </>
        }
        actions={
          writable ? (
            <DashboardButton variant="primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden /> {t('courses.course.new')}
            </DashboardButton>
          ) : null
        }
      />
      {list.error ? (
        <PageBody>
          <ErrorNotice error={list.error} />
        </PageBody>
      ) : (
        <ListTable<Course>
          rows={rows}
          getRowId={(course) => course.id}
          getRowLabel={(course) => course.title}
          columns={columns}
          // A delete that fails for some courses leaves the others in the trash: not "nothing changed".
          labels={{ ...listTableLabels(t), deleteFailed: t('courses.list.deleteFailed') }}
          manualSorting
          selectable={writable}
          loading={list.isPending}
          onRowOpen={(course) => open(course)}
          rowActions={rowActions}
          deletion={
            writable
              ? {
                  onDelete: async (selected) => {
                    const results = await Promise.allSettled(
                      selected.map((course) => api.courses.remove(course.id)),
                    );
                    await queryClient.invalidateQueries({ queryKey: courseKeys.root(slug) });
                    const failed = results.find((result) => result.status === 'rejected');
                    if (failed) {
                      toast.error(errorMessage(t, failed.reason));
                      throw failed.reason;
                    }
                  },
                  onUndo: async (selected) => {
                    await restore.mutateAsync(selected.map((course) => course.id));
                  },
                  confirm: true,
                }
              : undefined
          }
          emptyState={
            <p className="py-10 text-center text-sm text-muted-foreground">
              {q !== '' || eventFilter !== 'all' || status !== 'all'
                ? t('courses.list.emptyFiltered')
                : writable
                  ? t('courses.list.empty')
                  : t('courses.list.emptyReadOnly')}
            </p>
          }
          className={cn('px-4', list.isFetching && !list.isPending && 'opacity-80')}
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
      {creating ? (
        <NewCourseDialog
          eventId={eventFilter === 'all' || eventFilter === 'none' ? null : eventFilter}
          onClose={() => setCreating(false)}
          onCreated={(course) => {
            setCreating(false);
            void navigate({
              to: '/t/$tenant/courses/$courseId',
              params: { tenant: slug, courseId: course.id },
            });
          }}
        />
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------- events

function EventsTab() {
  const { t } = useI18n();
  const { api } = useCourses();
  const { writable } = useCoursePermissions();
  const events = useEvents();
  const items = events.data?.items ?? [];
  const byId = useMemo(() => new Map(items.map((event) => [event.id, event])), [items]);
  const serverIds = useMemo(() => items.map((event) => event.id), [items]);
  const order = useOrderedIds(serverIds, (ids) => api.events.order(ids));
  const [editing, setEditing] = useState<CourseEvent | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CourseEvent | null>(null);
  const restore = useCoursesMutation({
    mutationFn: (id: string) => api.events.restore(id),
    success: t('courses.event.restored'),
  });
  const remove = useCoursesMutation({
    mutationFn: (event: CourseEvent) => api.events.remove(event.id),
    onSuccess: (_result, event) =>
      deletedToast(t('courses.event.deleted', { title: event.title }), t('list.undo'), () =>
        restore.mutate(event.id),
      ),
  });
  const reorderable = writable && events.data?.complete === true;

  return (
    <>
      <PageToolbar
        filters={
          writable ? (
            <p className="hidden text-sm text-muted-foreground sm:block">
              {t('courses.event.orderHint')}
            </p>
          ) : undefined
        }
        actions={
          writable ? (
            <DashboardButton variant="primary" onClick={() => setEditing('new')}>
              <Plus aria-hidden /> {t('courses.event.new')}
            </DashboardButton>
          ) : null
        }
      />
      <PageBody className="grid gap-4 pb-10">
        {events.error ? <ErrorNotice error={events.error} /> : null}
        {events.isPending ? (
          <div className="grid gap-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : null}
        {events.data?.complete === false ? (
          <p className="text-sm text-muted-foreground">{t('courses.order.tooMany')}</p>
        ) : null}
        {events.data !== undefined && items.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {t('courses.event.empty')}
          </p>
        ) : null}
        {items.length > 0 ? (
          <SortableList
            ids={order.ids}
            onReorder={order.reorder}
            disabled={!reorderable}
            busy={order.saving}
            itemLabel={(id) => byId.get(id)?.title ?? id}
            renderItem={(id, handle) => {
              const event = byId.get(id);
              return event === undefined ? null : (
                <EventCard
                  event={event}
                  handle={handle}
                  writable={writable}
                  onEdit={() => setEditing(event)}
                  onDelete={() => setDeleting(event)}
                />
              );
            }}
          />
        ) : null}
        <CourseGroupCard
          eventId="none"
          title={t('courses.event.withoutEvent')}
          writable={writable}
        />
      </PageBody>
      {editing !== null ? (
        <EventDialog
          event={editing === 'new' ? undefined : editing}
          readOnly={!writable}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <DashboardConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => (next ? undefined : setDeleting(null))}
        title={t('courses.event.deleteTitle', { title: deleting?.title ?? '' })}
        description={t('courses.event.deleteBody')}
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          if (deleting !== null) remove.mutate(deleting);
          setDeleting(null);
        }}
      />
    </>
  );
}

function CoverThumb({ file }: { file: string | null }) {
  const base = useMediaBase();
  if (file === null || base === null) return null;
  return (
    <img
      src={coverInputValue(file, base)}
      alt=""
      className="hidden h-10 w-16 shrink-0 rounded border object-cover sm:block"
      loading="lazy"
    />
  );
}

function EventCard({
  event,
  handle,
  writable,
  onEdit,
  onDelete,
}: {
  event: CourseEvent;
  handle: ReactNode;
  writable: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const toggle = () => setExpanded((value) => !value);
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex min-w-0 items-center gap-2 p-2 sm:p-3">
        {handle}
        <CoverThumb file={event.image_file} />
        <button
          type="button"
          className="grid min-w-0 flex-1 cursor-pointer gap-0.5 text-left"
          onClick={toggle}
          aria-expanded={expanded}
        >
          <span className="truncate font-medium">{event.title}</span>
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {t('courses.event.courseCount', { count: event.course_count })}
            <AccessBadges access={event.access} />
          </span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          onClick={toggle}
          aria-label={expanded ? t('courses.event.hideCourses') : t('courses.event.showCourses')}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        </Button>
        <DashboardMenu>
          <DashboardMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              aria-label={t('courses.action.more', { title: event.title })}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          </DashboardMenuTrigger>
          <DashboardMenuContent align="end">
            <DashboardMenuItem onSelect={onEdit}>
              {writable ? <Pencil aria-hidden /> : <Eye aria-hidden />}
              {writable ? t('courses.action.edit') : t('courses.action.view')}
            </DashboardMenuItem>
            {writable ? (
              <DashboardMenuItem onSelect={onDelete} className="text-destructive">
                <Trash2 aria-hidden /> {t('courses.action.delete')}
              </DashboardMenuItem>
            ) : null}
          </DashboardMenuContent>
        </DashboardMenu>
      </div>
      {expanded ? (
        <div className="border-t p-2 sm:p-3">
          <CourseOrderList eventId={event.id} writable={writable} />
        </div>
      ) : null}
    </div>
  );
}

/** "Corsi senza evento": the courses outside any event, in their own order. */
function CourseGroupCard({
  eventId,
  title,
  writable,
}: {
  eventId: string;
  title: string;
  writable: boolean;
}) {
  return (
    <section className="grid gap-2 rounded-lg border bg-card p-2 sm:p-3">
      <h2 className="px-1 text-sm font-medium">{title}</h2>
      <CourseOrderList eventId={eventId} writable={writable} />
    </section>
  );
}

/** Courses of an event (or `none`) in their order, reordered by dragging. */
function CourseOrderList({ eventId, writable }: { eventId: string; writable: boolean }) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const navigate = useNavigate();
  const courses = useEventCourses(eventId);
  const items = courses.data?.items ?? [];
  const byId = useMemo(() => new Map(items.map((course) => [course.id, course])), [items]);
  const serverIds = useMemo(() => items.map((course) => course.id), [items]);
  const order = useOrderedIds(serverIds, (ids) =>
    api.events.coursesOrder(eventId === 'none' ? null : eventId, ids),
  );
  if (courses.error) return <ErrorNotice error={courses.error} />;
  if (courses.isPending) return <Skeleton className="h-10 w-full" />;
  if (items.length === 0)
    return (
      <p className="px-1 py-2 text-sm text-muted-foreground">{t('courses.event.noCourses')}</p>
    );
  const tooMany = courses.data?.complete === false;
  return (
    <>
      {tooMany ? (
        <p className="px-1 pb-2 text-xs text-muted-foreground">
          {t('courses.order.tooManyCourses')}
        </p>
      ) : null}
      <SortableList
        ids={order.ids}
        onReorder={order.reorder}
        disabled={!writable || tooMany}
        busy={order.saving}
        itemLabel={(id) => byId.get(id)?.title ?? id}
        className="gap-1"
        renderItem={(id, handle) => {
          const course = byId.get(id);
          if (course === undefined) return null;
          return (
            <div className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-2 py-1.5">
              {handle}
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer truncate text-left text-sm hover:underline"
                onClick={() =>
                  void navigate({
                    to: '/t/$tenant/courses/$courseId',
                    params: { tenant: slug, courseId: course.id },
                  })
                }
              >
                {course.title}
              </button>
              <AccessBadges access={course.access} compact />
              <StatusPill status={course.status} />
            </div>
          );
        }}
      />
    </>
  );
}
