import {
  COURSE_DESCRIPTION_MAX,
  COURSE_TITLE_MAX,
  type CourseDetail,
  type CourseLesson,
  type CourseModule,
  type CourseOutline,
} from '@amable/api-types';
import { LOCALES, type Locale } from '@amable/i18n/client';
import {
  DashboardButton,
  DashboardConfirmDialog,
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuTrigger,
  PageBody,
  PageToolbar,
  toast,
  usePageChrome,
} from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ArrowRightLeft, Eye, MoreHorizontal, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import {
  useCourse,
  useCoursePermissions,
  useCourses,
  useCoursesMutation,
  useOrderedIds,
  useOutline,
} from '../api/hooks';
import { accessDraft, accessPatch, deletedTags } from '../lib/access';
import { coverPatch } from '../lib/media';
import { languageName } from '../lib/translations';
import { AccessRulesEditor } from '../components/access-editor';
import { CourseActions } from '../components/course-actions';
import { ReportTab, StudentsTab } from '../components/course-stats';
import { EventSelect, MoveLessonDialog, NewLessonDialog } from '../components/course-dialogs';
import {
  AccessBadges,
  Choice,
  FormField,
  PageState,
  Pill,
  SectionCard,
  StatusPill,
  TrashedNotice,
  VideoBadge,
} from '../components/common';
import { CoverField } from '../components/cover-input';
import { UnsavedChangesGuard } from '../components/unsaved-guard';
import { ModuleDialog } from '../components/entity-dialogs';
import { SortableList } from '../components/sortable-list';
import { CourseTrash } from '../components/trash';
import {
  LocaleSwitcher,
  saveTranslations,
  TextFields,
  useTranslationDrafts,
} from '../components/translations';
import type { CourseTab } from '../routes';

export function CourseDetailPage() {
  const { t } = useI18n();
  const { slug } = useCourses();
  const navigate = useNavigate();
  const { courseId = '' } = useParams({ strict: false }) as { courseId?: string };
  const search: { tab?: Exclude<CourseTab, 'contents'> } = useSearch({ strict: false });
  const { can, ready } = useCoursePermissions();
  // The students list shows names and emails: it needs contacts:read too (like the server).
  const students = ready && can('contacts:read');
  const tab: CourseTab =
    search.tab === undefined || (search.tab === 'students' && !students) ? 'contents' : search.tab;
  const course = useCourse(courseId);
  // The settings form starts again from the server after its own save, or when the course
  // changes elsewhere while it has no unsaved edits (it never drops what the admin typed).
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  // The language being edited survives the reload after a save.
  const shown = useState<Locale | null>(null);
  usePageChrome({
    title: course.data?.title ?? t('nav.courses'),
    ...(course.data === undefined
      ? {}
      : {
          status: t(`courses.status.${course.data.status}`),
          statusTone:
            course.data.status === 'published' ? ('success' as const) : ('neutral' as const),
        }),
    tabs: [
      { value: 'contents', label: t('courses.tab.contents') },
      { value: 'settings', label: t('courses.tab.settings') },
      ...(students ? [{ value: 'students', label: t('courses.tab.students') }] : []),
      { value: 'report', label: t('courses.tab.report') },
    ],
    tab,
    onTabChange: (value) =>
      void navigate({
        to: '/t/$tenant/courses/$courseId',
        params: { tenant: slug, courseId },
        search:
          value === 'settings' || value === 'students' || value === 'report' ? { tab: value } : {},
      }),
  });
  return (
    <PageState isPending={course.isPending} error={course.error}>
      {() =>
        course.data === undefined ? null : course.data.deleted_at !== null ? (
          <TrashedNotice message={t('courses.course.inTrash')} />
        ) : tab === 'settings' ? (
          <SettingsTab
            key={`${course.data.id}:${String(version)}`}
            course={course.data}
            onReload={reload}
            shown={shown}
          />
        ) : tab === 'students' ? (
          <StudentsTab courseId={course.data.id} back={<BackToCourses />} />
        ) : tab === 'report' ? (
          <ReportTab courseId={course.data.id} back={<BackToCourses />} />
        ) : (
          <ContentsTab course={course.data} />
        )
      }
    </PageState>
  );
}

// ----------------------------------------------------------------- contents

function ContentsTab({ course }: { course: CourseDetail }) {
  const { t } = useI18n();
  const { writable } = useCoursePermissions();
  const outline = useOutline(course.id);
  const [moduleDialog, setModuleDialog] = useState<CourseModule | 'new' | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  return (
    <>
      <PageToolbar
        filters={
          <>
            <BackToCourses />
            <AccessBadges access={course.access} />
          </>
        }
        actions={
          <>
            <DashboardButton
              variant={showTrash ? 'muted' : 'ghost'}
              aria-pressed={showTrash}
              onClick={() => setShowTrash((value) => !value)}
            >
              <Trash2 aria-hidden /> {t('courses.trash.toggle')}
            </DashboardButton>
            {writable ? (
              <DashboardButton onClick={() => setModuleDialog('new')}>
                <Plus aria-hidden /> {t('courses.module.add')}
              </DashboardButton>
            ) : null}
            <CourseActions course={course} />
          </>
        }
      />
      {showTrash ? (
        <PageBody className="pb-0">
          <CourseTrash courseId={course.id} />
        </PageBody>
      ) : null}
      <PageState isPending={outline.isPending} error={outline.error}>
        {() =>
          outline.data === undefined ? null : (
            <Outline outline={outline.data} writable={writable} onEditModule={setModuleDialog} />
          )
        }
      </PageState>
      {moduleDialog !== null ? (
        <ModuleDialog
          courseId={course.id}
          baseLocale={course.locale}
          module={moduleDialog === 'new' ? undefined : moduleDialog}
          readOnly={!writable}
          onClose={() => setModuleDialog(null)}
        />
      ) : null}
    </>
  );
}

function BackToCourses() {
  const { t } = useI18n();
  const { slug } = useCourses();
  const navigate = useNavigate();
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() =>
        void navigate({ to: '/t/$tenant/courses', params: { tenant: slug }, search: {} })
      }
    >
      ← {t('nav.courses')}
    </Button>
  );
}

type OutlineModule = CourseOutline['modules'][number];

function Outline({
  outline,
  writable,
  onEditModule,
}: {
  outline: CourseOutline;
  writable: boolean;
  onEditModule: (module: CourseModule) => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const modules = outline.modules;
  const byId = useMemo(() => new Map(modules.map((module) => [module.id, module])), [modules]);
  const serverIds = useMemo(() => modules.map((module) => module.id), [modules]);
  const order = useOrderedIds(serverIds, (ids) => api.courses.modulesOrder(outline.course.id, ids));
  const [addingTo, setAddingTo] = useState<CourseModule | null>(null);
  const [moving, setMoving] = useState<CourseLesson | null>(null);
  const [deleting, setDeleting] = useState<{
    kind: 'module' | 'lesson';
    id: string;
    title: string;
  } | null>(null);
  const restore = useCoursesMutation({
    mutationFn: (target: { kind: 'module' | 'lesson'; id: string }): Promise<unknown> =>
      target.kind === 'module' ? api.modules.restore(target.id) : api.lessons.restore(target.id),
    success: t('courses.common.restored'),
  });
  const remove = useCoursesMutation({
    mutationFn: (target: { kind: 'module' | 'lesson'; id: string; title: string }) =>
      target.kind === 'module' ? api.modules.remove(target.id) : api.lessons.remove(target.id),
    onSuccess: (_result, target) =>
      toast.success(t('courses.common.deleted', { title: target.title }), {
        action: { label: t('list.undo'), onClick: () => restore.mutate(target) },
      }),
  });

  return (
    <PageBody className="grid gap-3 pb-10">
      {modules.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {writable ? t('courses.module.empty') : t('courses.module.emptyReadOnly')}
        </p>
      ) : (
        <SortableList
          ids={order.ids}
          onReorder={order.reorder}
          disabled={!writable}
          busy={order.saving}
          itemLabel={(id) => byId.get(id)?.title ?? id}
          className="gap-3"
          renderItem={(id, handle) => {
            const module = byId.get(id);
            return module === undefined ? null : (
              <ModuleCard
                module={module}
                handle={handle}
                writable={writable}
                canMove={modules.length > 1}
                onEdit={() => onEditModule(module)}
                onAddLesson={() => setAddingTo(module)}
                onDelete={() => setDeleting({ kind: 'module', id: module.id, title: module.title })}
                onMoveLesson={setMoving}
                onDeleteLesson={(lesson) =>
                  setDeleting({ kind: 'lesson', id: lesson.id, title: lesson.title })
                }
              />
            );
          }}
        />
      )}
      {addingTo !== null ? (
        <NewLessonDialog module={addingTo} onClose={() => setAddingTo(null)} />
      ) : null}
      {moving !== null ? (
        <MoveLessonDialog lesson={moving} modules={modules} onClose={() => setMoving(null)} />
      ) : null}
      <DashboardConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => (next ? undefined : setDeleting(null))}
        title={
          deleting?.kind === 'module'
            ? t('courses.module.deleteTitle', { title: deleting.title })
            : t('courses.lesson.deleteTitle', { title: deleting?.title ?? '' })
        }
        description={
          deleting?.kind === 'module'
            ? t('courses.module.deleteBody')
            : t('courses.lesson.deleteBody')
        }
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          if (deleting !== null) remove.mutate(deleting);
          setDeleting(null);
        }}
      />
    </PageBody>
  );
}

function RowMenu({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <DashboardMenu>
      <DashboardMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label={t('courses.action.more', { title })}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DashboardMenuTrigger>
      <DashboardMenuContent align="end">{children}</DashboardMenuContent>
    </DashboardMenu>
  );
}

function ModuleCard({
  module,
  handle,
  writable,
  canMove,
  onEdit,
  onAddLesson,
  onDelete,
  onMoveLesson,
  onDeleteLesson,
}: {
  module: OutlineModule;
  handle: ReactNode;
  writable: boolean;
  canMove: boolean;
  onEdit: () => void;
  onAddLesson: () => void;
  onDelete: () => void;
  onMoveLesson: (lesson: CourseLesson) => void;
  onDeleteLesson: (lesson: CourseLesson) => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const navigate = useNavigate();
  const lessons = module.lessons;
  const byId = useMemo(() => new Map(lessons.map((lesson) => [lesson.id, lesson])), [lessons]);
  const serverIds = useMemo(() => lessons.map((lesson) => lesson.id), [lessons]);
  const order = useOrderedIds(serverIds, (ids) => api.modules.lessonsOrder(module.id, ids));
  const openLesson = (lesson: CourseLesson) =>
    void navigate({
      to: '/t/$tenant/courses/$courseId/lessons/$lessonId',
      params: { tenant: slug, courseId: lesson.course_id, lessonId: lesson.id },
    });

  return (
    <section className="rounded-lg border bg-card" aria-label={module.title}>
      <div className="flex min-w-0 items-center gap-2 p-2 sm:p-3">
        {handle}
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h3 className="truncate font-medium">{module.title}</h3>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {t('courses.module.lessonCount', { count: module.lesson_count })}
            {module.lessons_desc ? (
              <Pill tone="neutral">{t('courses.module.newestFirstBadge')}</Pill>
            ) : null}
            <AccessBadges access={module.access} />
          </div>
        </div>
        {writable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={onAddLesson}
            aria-label={t('courses.lesson.addTo', { module: module.title })}
          >
            <Plus aria-hidden /> <span className="hidden sm:inline">{t('courses.lesson.add')}</span>
          </Button>
        ) : null}
        <RowMenu title={module.title}>
          <DashboardMenuItem onSelect={onEdit}>
            {writable ? <Pencil aria-hidden /> : <Eye aria-hidden />}
            {writable ? t('courses.action.edit') : t('courses.action.view')}
          </DashboardMenuItem>
          {writable ? (
            <DashboardMenuItem onSelect={onDelete} className="text-destructive">
              <Trash2 aria-hidden /> {t('courses.action.delete')}
            </DashboardMenuItem>
          ) : null}
        </RowMenu>
      </div>
      <div className="border-t p-2 sm:p-3">
        {lessons.length === 0 ? (
          <p className="px-1 py-1 text-sm text-muted-foreground">{t('courses.lesson.empty')}</p>
        ) : (
          <SortableList
            ids={order.ids}
            onReorder={order.reorder}
            disabled={!writable}
            busy={order.saving}
            itemLabel={(id) => byId.get(id)?.title ?? id}
            className="gap-1"
            renderItem={(id, lessonHandle) => {
              const lesson = byId.get(id);
              if (lesson === undefined) return null;
              return (
                <div className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-2 py-1">
                  {lessonHandle}
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer truncate py-1 text-left text-sm hover:underline"
                    onClick={() => openLesson(lesson)}
                  >
                    {lesson.title}
                  </button>
                  <AccessBadges access={lesson.access} compact />
                  <VideoBadge videos={lesson.videos} />
                  <StatusPill status={lesson.status} lesson />
                  <RowMenu title={lesson.title}>
                    <DashboardMenuItem onSelect={() => openLesson(lesson)}>
                      {writable ? <Pencil aria-hidden /> : <Eye aria-hidden />}{' '}
                      {writable ? t('courses.action.edit') : t('courses.action.view')}
                    </DashboardMenuItem>
                    {writable && canMove ? (
                      <DashboardMenuItem onSelect={() => onMoveLesson(lesson)}>
                        <ArrowRightLeft aria-hidden /> {t('courses.lesson.move')}
                      </DashboardMenuItem>
                    ) : null}
                    {writable ? (
                      <DashboardMenuItem
                        onSelect={() => onDeleteLesson(lesson)}
                        className="text-destructive"
                      >
                        <Trash2 aria-hidden /> {t('courses.action.delete')}
                      </DashboardMenuItem>
                    ) : null}
                  </RowMenu>
                </div>
              );
            }}
          />
        )}
      </div>
    </section>
  );
}

// ----------------------------------------------------------------- settings

function SettingsTab({
  course,
  onReload,
  shown,
}: {
  course: CourseDetail;
  onReload: () => void;
  shown: readonly [Locale | null, (locale: Locale | null) => void];
}) {
  const { t, locale: uiLocale } = useI18n();
  const { slug, api } = useCourses();
  const { writable } = useCoursePermissions();
  const [initial] = useState(course);
  const [title, setTitle] = useState(initial.title);
  const [description, setDescription] = useState(initial.description);
  const [eventId, setEventId] = useState(initial.event_id);
  const [locale, setLocale] = useState<Locale>(initial.locale);
  const [cover, setCover] = useState<string | null>(null);
  const initialAccess = useMemo(() => accessDraft(initial.access), [initial.access]);
  const deleted = useMemo(() => deletedTags(initial.access), [initial.access]);
  const [access, setAccess] = useState(initialAccess);
  const image = coverPatch(cover, slug);
  const rules = accessPatch(initialAccess, access, deleted);
  const translations = useTranslationDrafts(initial.translations, initial.locale, shown);
  const baseDirty =
    title !== initial.title ||
    description !== initial.description ||
    eventId !== initial.event_id ||
    locale !== initial.locale ||
    cover !== null ||
    'access' in rules.patch ||
    !rules.valid;
  const dirty = baseDirty || translations.dirty;
  const valid = title.trim() !== '' && image.valid && rules.valid;

  useEffect(() => {
    if (!dirty && course.updated_at !== initial.updated_at) onReload();
  }, [dirty, course.updated_at, initial.updated_at, onReload]);

  const save = useCoursesMutation({
    mutationFn: async () => {
      if (baseDirty)
        await api.courses.update(course.id, {
          title: title.trim(),
          description: description.trim(),
          event_id: eventId,
          locale,
          ...image.patch,
          ...rules.patch,
        });
      await saveTranslations(api, 'course', course.id, translations);
    },
    success: t('courses.course.saved'),
    onSuccess: onReload,
  });

  return (
    <>
      <PageToolbar
        filters={<BackToCourses />}
        actions={
          <>
            {writable ? (
              <DashboardButton
                variant="primary"
                disabled={!dirty || !valid || save.isPending}
                onClick={() => save.mutate(undefined)}
              >
                <Save aria-hidden /> {t('common.save')}
              </DashboardButton>
            ) : null}
            <CourseActions course={course} dirty={dirty} />
          </>
        }
      />
      <UnsavedChangesGuard dirty={dirty} />
      <PageBody className="grid grid-cols-1 gap-4 pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="grid min-w-0 content-start gap-4">
          <SectionCard title={t('courses.course.details')}>
            <LocaleSwitcher
              state={translations}
              base={initial.locale}
              kind="course"
              entityId={course.id}
              writable={writable}
            />
            <fieldset disabled={!writable} className="mt-3 grid min-w-0 gap-3">
              <TextFields
                state={translations}
                title={title}
                description={description}
                onTitle={setTitle}
                onDescription={setDescription}
                rows={4}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label={t('courses.field.event')} hint={t('courses.field.eventMoveHint')}>
                  {(id) => (
                    <EventSelect
                      id={id}
                      value={eventId}
                      onChange={setEventId}
                      disabled={!writable}
                    />
                  )}
                </FormField>
                <FormField label={t('courses.field.locale')} hint={t('courses.field.localeHint')}>
                  {(id) => (
                    <Choice
                      id={id}
                      value={locale}
                      options={LOCALES.map((value) => ({
                        value,
                        label: languageName(value, uiLocale, true),
                      }))}
                      onChange={(value) => setLocale((value ?? course.locale) as Locale)}
                      disabled={!writable}
                    />
                  )}
                </FormField>
              </div>
              <CoverField
                file={initial.image_file}
                text={cover}
                onTextChange={setCover}
                disabled={!writable}
              />
            </fieldset>
          </SectionCard>
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <SectionCard title={t('courses.access.title')}>
            <AccessRulesEditor
              value={access}
              deleted={deleted}
              onChange={setAccess}
              disabled={!writable}
              top={eventId === null}
            />
          </SectionCard>
        </div>
      </PageBody>
    </>
  );
}
