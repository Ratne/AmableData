import type { CourseDetail, CourseLessonDetail, RichText } from '@amable/api-types';
import { AmableEditor, type JSONContent } from '@amable/editor';
import type { Locale } from '@amable/i18n/client';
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
import { useNavigate, useParams } from '@tanstack/react-router';
import { EyeOff, Info, MoreHorizontal, Rocket, Save, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../../i18n';
import { editorLabels } from '../../../lib/labels';
import {
  courseKeys,
  useCourse,
  useCoursePermissions,
  useCourses,
  useCoursesMutation,
  useLesson,
} from '../api/hooks';
import { accessDraft, accessPatch, deletedTags } from '../lib/access';
import { AccessRulesEditor } from '../components/access-editor';
import { PageState, SectionCard, TrashedNotice } from '../components/common';
import { LessonFiles, useFileTransfers, type FileTransfers } from '../components/lesson-files';
import { LessonVideos } from '../components/lesson-video';
import {
  LocaleSwitcher,
  saveTranslations,
  TextFields,
  useTranslationDrafts,
} from '../components/translations';
import { UnsavedChangesGuard } from '../components/unsaved-guard';

export function LessonEditorPage() {
  const { t } = useI18n();
  const { courseId = '', lessonId = '' } = useParams({ strict: false }) as {
    courseId?: string;
    lessonId?: string;
  };
  const lesson = useLesson(lessonId);
  // The lesson says which course it belongs to (the URL may be stale).
  const course = useCourse(lesson.data?.course_id ?? courseId);
  // The form starts again from the server after its own save, or when the lesson changes
  // elsewhere (e.g. published) while it has no unsaved edits.
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  // The language being edited survives the reload after a save.
  const shown = useState<Locale | null>(null);
  // Uploads outlive the form too (it starts again after a save).
  const uploads = useFileTransfers();
  usePageChrome({
    title: lesson.data?.title ?? t('courses.lesson.title'),
    ...(lesson.data === undefined
      ? {}
      : {
          status: t(`courses.lessonStatus.${lesson.data.status}`),
          statusTone:
            lesson.data.status === 'published' ? ('success' as const) : ('neutral' as const),
        }),
  });
  return (
    <PageState isPending={lesson.isPending} error={lesson.error}>
      {() =>
        lesson.data === undefined ? null : lesson.data.deleted_at !== null ? (
          <TrashedNotice message={t('courses.lesson.inTrash')} />
        ) : (
          <LessonForm
            key={`${lesson.data.id}:${String(version)}`}
            lesson={lesson.data}
            course={course.data}
            onReload={reload}
            shown={shown}
            uploads={uploads}
          />
        )
      }
    </PageState>
  );
}

function LessonForm({
  lesson,
  course,
  onReload,
  shown,
  uploads,
}: {
  lesson: CourseLessonDetail;
  course: CourseDetail | undefined;
  onReload: () => void;
  shown: readonly [Locale | null, (locale: Locale | null) => void];
  uploads: FileTransfers;
}) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const { writable, publishable } = useCoursePermissions();
  const navigate = useNavigate();
  const [initial] = useState(lesson);
  const [title, setTitle] = useState(initial.title);
  const [description, setDescription] = useState(initial.description);
  const [content, setContent] = useState<JSONContent | null>(initial.content as JSONContent | null);
  // The editor's own reading of the saved document: it also reports updates that change
  // nothing (e.g. when it becomes editable), so only a different document counts as a change.
  const [baseline, setBaseline] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const contentChanged = touched && baseline !== null && JSON.stringify(content) !== baseline;
  const initialAccess = useMemo(() => accessDraft(initial.access), [initial.access]);
  const deleted = useMemo(() => deletedTags(initial.access), [initial.access]);
  const [access, setAccess] = useState(initialAccess);
  const [deleting, setDeleting] = useState(false);
  const rules = accessPatch(initialAccess, access, deleted);
  const base = course?.locale ?? null;
  const translations = useTranslationDrafts(initial.translations, base, shown);
  const editing = translations.active;
  const baseDirty =
    title !== initial.title ||
    description !== initial.description ||
    contentChanged ||
    'access' in rules.patch ||
    !rules.valid;
  const dirty = baseDirty || translations.dirty;
  const valid = title.trim() !== '' && rules.valid;
  const published = lesson.status === 'published';
  const backToCourse = () =>
    void navigate({
      to: '/t/$tenant/courses/$courseId',
      params: { tenant: slug, courseId: lesson.course_id },
      search: {},
    });

  useEffect(() => {
    if (!dirty && lesson.updated_at !== initial.updated_at) onReload();
  }, [dirty, lesson.updated_at, initial.updated_at, onReload]);

  const save = useCoursesMutation({
    mutationFn: async () => {
      if (baseDirty)
        await api.lessons.update(lesson.id, {
          title: title.trim(),
          description: description.trim(),
          ...(contentChanged ? { content: content as CourseLessonDetail['content'] } : {}),
          ...rules.patch,
        });
      await saveTranslations(api, 'lesson', lesson.id, translations);
    },
    success: t('courses.lesson.saved'),
    onSuccess: onReload,
  });
  const publish = useCoursesMutation({
    mutationFn: () =>
      published ? api.lessons.unpublish(lesson.id) : api.lessons.publish(lesson.id),
    success: (saved) =>
      t(saved.status === 'published' ? 'courses.lesson.published' : 'courses.lesson.unpublished'),
  });
  const restore = useCoursesMutation({
    mutationFn: () => api.lessons.restore(lesson.id),
    success: t('courses.common.restored'),
  });
  const remove = useCoursesMutation({
    mutationFn: () => api.lessons.remove(lesson.id),
    // Not the lesson itself: it is gone, refetching it would flash "not found".
    invalidate: [
      courseKeys.course(slug, lesson.course_id),
      courseKeys.outline(slug, lesson.course_id),
      courseKeys.lists(slug),
      courseKeys.allEventCourses(slug),
    ],
    onSuccess: () => {
      toast.success(t('courses.common.deleted', { title: lesson.title }), {
        action: { label: t('list.undo'), onClick: () => restore.mutate(undefined) },
      });
      backToCourse();
    },
  });

  return (
    <>
      <PageToolbar
        filters={
          <Button variant="ghost" size="sm" onClick={backToCourse} className="max-w-full">
            <span className="truncate">← {course?.title ?? t('courses.lesson.backToCourse')}</span>
          </Button>
        }
        actions={
          <>
            {publishable ? (
              <DashboardButton
                variant={published ? 'secondary' : 'primary'}
                disabled={publish.isPending || dirty}
                title={dirty ? t('courses.common.saveFirst') : undefined}
                onClick={() => publish.mutate(undefined)}
              >
                {published ? <EyeOff aria-hidden /> : <Rocket aria-hidden />}
                {published ? t('courses.action.unpublish') : t('courses.action.publish')}
              </DashboardButton>
            ) : null}
            {writable ? (
              <DashboardButton
                variant={publishable ? 'secondary' : 'primary'}
                disabled={!dirty || !valid || save.isPending}
                onClick={() => save.mutate(undefined)}
              >
                <Save aria-hidden /> {t('common.save')}
              </DashboardButton>
            ) : null}
            {writable ? (
              <DashboardMenu>
                <DashboardMenuTrigger asChild>
                  <DashboardButton
                    size="icon"
                    aria-label={t('courses.action.more', { title: lesson.title })}
                  >
                    <MoreHorizontal aria-hidden />
                  </DashboardButton>
                </DashboardMenuTrigger>
                <DashboardMenuContent align="end">
                  <DashboardMenuItem
                    onSelect={() => setDeleting(true)}
                    disabled={dirty}
                    className="text-destructive"
                  >
                    <Trash2 aria-hidden /> {t('courses.action.delete')}
                  </DashboardMenuItem>
                </DashboardMenuContent>
              </DashboardMenu>
            ) : null}
          </>
        }
      />
      <UnsavedChangesGuard dirty={dirty} />
      <PageBody className="grid grid-cols-1 gap-4 pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="grid min-w-0 content-start gap-4">
          {published && course?.status === 'draft' ? (
            <p className="flex items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sm">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t('courses.lesson.courseDraft')}
            </p>
          ) : null}
          <SectionCard title={t('courses.lesson.title')} className="min-w-0">
            <div className="grid min-w-0 gap-3">
              <LocaleSwitcher
                state={translations}
                base={base}
                kind="lesson"
                entityId={lesson.id}
                writable={writable}
              />
              <fieldset disabled={!writable} className="grid min-w-0 gap-3">
                <TextFields
                  state={translations}
                  title={title}
                  description={description}
                  onTitle={setTitle}
                  onDescription={setDescription}
                />
              </fieldset>
            </div>
            <div className="mt-3 grid min-w-0 grid-cols-1 gap-1.5">
              <span className="text-sm font-medium">{t('courses.lesson.content')}</span>
              <AmableEditor
                // One editor per language: each keeps its own reading of the saved document.
                key={editing === null ? 'base' : `${editing}:${String(translations.editorKey)}`}
                mode="rich"
                value={
                  editing === null
                    ? content
                    : (translations.text(editing).content as JSONContent | null)
                }
                onReady={(editor) => {
                  const json = JSON.stringify(editor.getJSON());
                  if (editing === null) setBaseline((saved) => saved ?? json);
                  else translations.contentReady(editing, json);
                }}
                onChange={(doc) => {
                  if (editing !== null) {
                    translations.setContent(editing, doc as RichText);
                    return;
                  }
                  setContent(doc);
                  setTouched(true);
                }}
                editable={writable}
                toolbar={writable ? 'full' : 'none'}
                liquidFields={null}
                labels={editorLabels(t)}
                placeholder={
                  editing === null
                    ? t('courses.lesson.contentPlaceholder')
                    : t('courses.translation.contentPlaceholder')
                }
                className="min-h-48 min-w-0 rounded-md border"
              />
            </div>
          </SectionCard>
          <LessonVideos lesson={lesson} courseLocale={base} writable={writable} />
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <SectionCard title={t('courses.access.title')}>
            <AccessRulesEditor
              value={access}
              deleted={deleted}
              onChange={setAccess}
              disabled={!writable}
            />
          </SectionCard>
          <LessonFiles
            lessonId={lesson.id}
            courseLocale={base}
            writable={writable}
            uploads={uploads}
          />
        </div>
      </PageBody>
      <DashboardConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t('courses.lesson.deleteTitle', { title: lesson.title })}
        description={t('courses.lesson.deleteBody')}
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          setDeleting(false);
          remove.mutate(undefined);
        }}
      />
    </>
  );
}
