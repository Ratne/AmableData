import {
  COURSE_FILE_ROLES,
  COURSE_TRACK_MAX_BYTES,
  type CourseFileRole,
  type CourseFileUpload,
  type CourseLessonFile,
  type MediaPart,
} from '@amable/api-types';
import type { Locale } from '@amable/i18n/client';
import {
  cn,
  DashboardConfirmDialog,
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuTrigger,
  toast,
} from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useQueryClient } from '@tanstack/react-query';
import {
  Captions,
  Download,
  ListOrdered,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CursorPager } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useCursorPages, useLeaveEmptyPage } from '../../../lib/cursor-pages';
import { downloadHref } from '../../../lib/download';
import { formatSize } from '../../landing/components/media-library';
import { uploadFile } from '../../landing/lib/upload-file';
import {
  courseKeys,
  COURSES_PAGE_SIZE,
  fileErrorMessage,
  useCourses,
  useCoursesMutation,
  useLessonFiles,
  useLessonFilesPage,
} from '../api/hooks';
import {
  defaultRole,
  fileChanges,
  isTrack,
  trackInSlot,
  uploadProblem,
  type UploadProblem,
} from '../lib/files';
import { languageName, translationLocales } from '../lib/translations';
import { Choice, ErrorNotice, FormField, Pill, SectionCard } from './common';

/**
 * "Allegati" of a lesson: files to download and the WebVTT subtitle and
 * chapter tracks of the video. Uploads go in parts with progress, one file
 * at a time; renaming, role and language changes, download, delete with undo.
 */

const ROLE_ICON: Record<CourseFileRole, typeof Paperclip> = {
  attachment: Paperclip,
  subtitle: Captions,
  chapter: ListOrdered,
};

interface Transfer {
  readonly id: string;
  readonly lessonId: string;
  readonly name: string;
  readonly progress: number;
  readonly error: string | null;
  readonly cancel: () => void;
}

/**
 * Files waiting or being sent, one at a time (same pattern as the Files
 * section). Kept by the lesson page, above the form that starts again after a
 * save, so a running upload stays visible and cancellable.
 */
export function useFileTransfers() {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const queryClient = useQueryClient();
  const [transfers, setTransfers] = useState<readonly Transfer[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const patch = (id: string, next: Partial<Transfer> | null) =>
    setTransfers((all) =>
      next === null
        ? all.filter((item) => item.id !== id)
        : all.map((item) => (item.id === id ? { ...item, ...next } : item)),
    );

  const busy = transfers.some((item) => item.error === null);
  useEffect(() => {
    if (!busy) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const add = (
    lessonId: string,
    files: readonly File[],
    role: CourseFileRole,
    locale: Locale | null,
  ) => {
    const uploader = {
      startUpload: (input: { filename: string; size: number }) =>
        api.files.startUpload(lessonId, input),
      sendPart: (upload: CourseFileUpload, part: number, chunk: Blob, signal: AbortSignal) =>
        api.files.sendPart(lessonId, upload, part, chunk, signal),
      completeUpload: (upload: CourseFileUpload, filename: string, parts: readonly MediaPart[]) =>
        api.files.completeUpload(lessonId, upload, { filename, parts: [...parts], role, locale }),
      cancelUpload: (upload: CourseFileUpload) => api.files.cancelUpload(lessonId, upload),
    };
    for (const file of files) {
      const id = crypto.randomUUID();
      const abort = new AbortController();
      const cancel = () => {
        abort.abort();
        patch(id, null);
      };
      setTransfers((all) => [
        ...all,
        { id, lessonId, name: file.name, progress: 0, error: null, cancel },
      ]);
      queue.current = queue.current.then(async () => {
        if (abort.signal.aborted) return;
        try {
          await uploadFile(uploader, file, {
            signal: abort.signal,
            onProgress: (progress) => patch(id, { progress }),
          });
          patch(id, null);
          toast.success(t('courses.files.uploaded', { name: file.name }));
          await queryClient.invalidateQueries({ queryKey: courseKeys.root(slug) });
        } catch (error) {
          if (!abort.signal.aborted) patch(id, { error: fileErrorMessage(t, error) });
        }
      });
    }
  };
  return { transfers, add };
}

/** "Lingua del corso (italiano)" for null, else the language. */
export function useLocaleLabel(courseLocale: Locale | null) {
  const { t, locale: uiLocale } = useI18n();
  return (locale: Locale | null) =>
    locale === null
      ? courseLocale === null
        ? t('courses.files.courseLanguage')
        : t('courses.files.courseLanguageNamed', {
            language: languageName(courseLocale, uiLocale),
          })
      : languageName(locale, uiLocale, true);
}

export type FileTransfers = ReturnType<typeof useFileTransfers>;

export function LessonFiles({
  lessonId,
  courseLocale,
  writable,
  uploads,
}: {
  lessonId: string;
  /** Language of the course (null while unknown): the base of the files. */
  courseLocale: Locale | null;
  writable: boolean;
  uploads: FileTransfers;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const pages = useCursorPages(lessonId);
  const files = useLessonFilesPage(lessonId, pages.cursor);
  useLeaveEmptyPage(pages, files);
  const items = files.data?.data ?? [];
  // Every live file (shared with the video panel): the dialogs check the track slots on all of them.
  const existing = useLessonFiles(lessonId).data?.items ?? [];
  const transfers = uploads.transfers.filter((item) => item.lessonId === lessonId);
  const localeLabel = useLocaleLabel(courseLocale);
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState<CourseLessonFile | null>(null);
  const [deleting, setDeleting] = useState<CourseLessonFile | null>(null);
  const restore = useCoursesMutation(
    {
      mutationFn: (file: CourseLessonFile) => api.files.restore(file.id),
      success: t('courses.common.restored'),
    },
    fileErrorMessage,
  );
  const remove = useCoursesMutation(
    {
      mutationFn: (file: CourseLessonFile) => api.files.remove(file.id),
      onSuccess: (_result, file) =>
        toast.success(t('courses.files.deleted', { name: file.filename }), {
          action: { label: t('list.undo'), onClick: () => restore.mutate(file) },
        }),
    },
    fileErrorMessage,
  );

  return (
    <SectionCard
      title={t('courses.lesson.attachments')}
      actions={
        writable ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() => setUploading(true)}
          >
            <Upload aria-hidden /> {t('courses.files.upload')}
          </Button>
        ) : null
      }
    >
      <div className="grid min-w-0 gap-2">
        {transfers.length > 0 ? (
          <ul className="grid gap-2 rounded-lg border p-2" aria-live="polite">
            {transfers.map((item) => (
              <li key={item.id} className="grid min-w-0 gap-1 text-sm">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7 shrink-0 cursor-pointer"
                    aria-label={t(item.error === null ? 'common.cancel' : 'courses.files.dismiss')}
                    onClick={item.cancel}
                  >
                    <X className="size-3.5" aria-hidden />
                  </Button>
                </div>
                {item.error === null ? (
                  <progress
                    className="h-2 w-full accent-primary"
                    max={1}
                    value={item.progress}
                    aria-label={t('courses.files.progress', { name: item.name })}
                  />
                ) : (
                  <p className="text-xs text-destructive" role="alert">
                    {item.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {files.error ? <ErrorNotice error={files.error} /> : null}
        {files.isPending ? <Skeleton className="h-12 w-full" /> : null}
        {files.data !== undefined && files.data.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t('courses.files.empty')}</p>
        ) : null}
        {items.length > 0 ? (
          <ul
            className={cn('grid gap-1.5', files.isFetching && !files.isPending && 'opacity-80')}
            aria-label={t('courses.lesson.attachments')}
          >
            {items.map((file) => {
              const Icon = ROLE_ICON[file.role];
              const download = () => downloadHref(api.files.contentUrl(file.id), file.filename);
              return (
                <li
                  key={file.id}
                  className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-2 py-1.5"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <button
                      type="button"
                      className="cursor-pointer truncate text-left text-sm font-medium hover:underline"
                      title={t('courses.files.download')}
                      onClick={download}
                    >
                      {file.filename}
                    </button>
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="tabular-nums">{formatSize(file.size)}</span>
                      <Pill tone={file.role === 'attachment' ? 'neutral' : 'info'}>
                        {t(`courses.files.role.${file.role}`)}
                      </Pill>
                      <span className="truncate">{localeLabel(file.locale)}</span>
                    </span>
                  </div>
                  <DashboardMenu>
                    <DashboardMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0 cursor-pointer"
                        aria-label={t('courses.action.more', { title: file.filename })}
                      >
                        <MoreHorizontal aria-hidden />
                      </Button>
                    </DashboardMenuTrigger>
                    <DashboardMenuContent align="end">
                      <DashboardMenuItem onSelect={download}>
                        <Download aria-hidden /> {t('courses.files.download')}
                      </DashboardMenuItem>
                      {writable ? (
                        <>
                          <DashboardMenuItem onSelect={() => setEditing(file)}>
                            <Pencil aria-hidden /> {t('courses.action.edit')}
                          </DashboardMenuItem>
                          <DashboardMenuItem
                            onSelect={() => setDeleting(file)}
                            className="text-destructive"
                          >
                            <Trash2 aria-hidden /> {t('courses.action.delete')}
                          </DashboardMenuItem>
                        </>
                      ) : null}
                    </DashboardMenuContent>
                  </DashboardMenu>
                </li>
              );
            })}
          </ul>
        ) : null}
        {items.length > 0 ? (
          <CursorPager
            pages={pages}
            size={COURSES_PAGE_SIZE}
            data={files.data}
            loading={files.isPlaceholderData}
          />
        ) : null}
      </div>
      {uploading ? (
        <UploadDialog
          existing={existing}
          courseLocale={courseLocale}
          onClose={() => setUploading(false)}
          onStart={(chosen, role, locale) => {
            setUploading(false);
            uploads.add(lessonId, chosen, role, locale);
          }}
        />
      ) : null}
      {editing !== null ? (
        <EditFileDialog
          file={editing}
          existing={existing}
          courseLocale={courseLocale}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <DashboardConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => (next ? undefined : setDeleting(null))}
        title={t('courses.files.deleteTitle', { name: deleting?.filename ?? '' })}
        description={t('courses.files.deleteBody')}
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          if (deleting !== null) remove.mutate(deleting);
          setDeleting(null);
        }}
      />
    </SectionCard>
  );
}

function FileDialog({
  title,
  description,
  submitLabel,
  canSubmit,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  submitLabel: string;
  canSubmit: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Type and language of a file, with what they mean for the student. */
function RoleAndLocaleFields({
  role,
  locale,
  courseLocale,
  onRole,
  onLocale,
}: {
  role: CourseFileRole;
  locale: Locale | null;
  courseLocale: Locale | null;
  onRole: (role: CourseFileRole) => void;
  onLocale: (locale: Locale | null) => void;
}) {
  const { t } = useI18n();
  const localeLabel = useLocaleLabel(courseLocale);
  // Until the course language is known, only "the course language" (null) can be chosen.
  const others = courseLocale === null ? [] : translationLocales(courseLocale);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label={t('courses.files.type')}
        hint={t(isTrack(role) ? 'courses.files.trackHint' : 'courses.files.attachmentHint')}
      >
        {(id) => (
          <Choice
            id={id}
            value={role}
            options={COURSE_FILE_ROLES.map((value) => ({
              value,
              label: t(`courses.files.role.${value}`),
            }))}
            onChange={(value) => onRole((value ?? 'attachment') as CourseFileRole)}
          />
        )}
      </FormField>
      <FormField
        label={t('courses.files.language')}
        hint={isTrack(role) ? t('courses.files.trackLanguageHint') : undefined}
      >
        {(id) => (
          <Choice
            id={id}
            value={locale}
            noneLabel={localeLabel(null)}
            options={others.map((value) => ({ value, label: localeLabel(value) }))}
            onChange={(value) => onLocale(value as Locale | null)}
          />
        )}
      </FormField>
    </div>
  );
}

function problemText(t: ReturnType<typeof useI18n>['t'], problem: UploadProblem): string | null {
  switch (problem.kind) {
    case 'none':
      return null;
    case 'oneTrack':
      return t('courses.files.problem.oneTrack');
    default:
      return t(`courses.files.problem.${problem.kind}`, { name: problem.name });
  }
}

function UploadDialog({
  existing,
  courseLocale,
  onClose,
  onStart,
}: {
  existing: readonly CourseLessonFile[];
  courseLocale: Locale | null;
  onClose: () => void;
  onStart: (files: File[], role: CourseFileRole, locale: Locale | null) => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<File[]>([]);
  const [role, setRole] = useState<CourseFileRole>('attachment');
  const [roleChosen, setRoleChosen] = useState(false);
  const [locale, setLocale] = useState<Locale | null>(null);
  const problem = uploadProblem(chosen, role);
  const message = problem === null ? null : problemText(t, problem);
  const replaced = trackInSlot(existing, role, locale);
  return (
    <FileDialog
      title={t('courses.files.uploadTitle')}
      description={t('courses.files.uploadBody')}
      submitLabel={t('courses.files.uploadSubmit')}
      canSubmit={problem === null}
      onSubmit={() => onStart(chosen, role, locale)}
      onClose={onClose}
    >
      <FormField label={t('courses.files.choose')} error={message}>
        {(id) => (
          <div>
            <input
              ref={input}
              id={id}
              type="file"
              multiple
              className="sr-only"
              onChange={(event) => {
                const list = [...(event.target.files ?? [])];
                setChosen(list);
                if (!roleChosen) setRole(defaultRole(list.map((file) => file.name)));
              }}
            />
            <Button
              type="button"
              variant="outline"
              className="cursor-pointer"
              onClick={() => input.current?.click()}
            >
              <Upload aria-hidden />
              {chosen.length === 0 ? t('courses.files.pick') : t('courses.files.pickOther')}
            </Button>
          </div>
        )}
      </FormField>
      {chosen.length > 0 ? (
        <ul className="grid gap-1 text-sm">
          {chosen.map((file, index) => (
            <li
              key={`${file.name}:${String(index)}`}
              className="flex min-w-0 justify-between gap-2"
            >
              <span className="truncate">{file.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {formatSize(file.size)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <RoleAndLocaleFields
        role={role}
        locale={locale}
        courseLocale={courseLocale}
        onRole={(next) => {
          setRole(next);
          setRoleChosen(true);
        }}
        onLocale={setLocale}
      />
      {replaced !== null ? (
        <p className="flex items-start gap-2 rounded-md bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('courses.files.replaces', { name: replaced.filename })}
        </p>
      ) : null}
    </FileDialog>
  );
}

function EditFileDialog({
  file,
  existing,
  courseLocale,
  onClose,
}: {
  file: CourseLessonFile;
  existing: readonly CourseLessonFile[];
  courseLocale: Locale | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const [filename, setFilename] = useState(file.filename);
  const [role, setRole] = useState(file.role);
  const [locale, setLocale] = useState<Locale | null>(file.locale);
  const changes = fileChanges(file, { filename, role, locale });
  const taken = trackInSlot(existing, role, locale, file.id);
  // The server reads the bytes again for a track: a file over 2 MB can never be one.
  const tooLarge = isTrack(role) && file.size > COURSE_TRACK_MAX_BYTES;
  const save = useCoursesMutation(
    {
      mutationFn: () => api.files.update(file.id, changes),
      success: t('courses.files.saved'),
      onSuccess: onClose,
    },
    fileErrorMessage,
  );
  return (
    <FileDialog
      title={t('courses.files.editTitle')}
      submitLabel={t('common.save')}
      canSubmit={
        Object.keys(changes).length > 0 &&
        filename.trim() !== '' &&
        taken === null &&
        !tooLarge &&
        !save.isPending
      }
      onSubmit={() => save.mutate(undefined)}
      onClose={onClose}
    >
      <FormField label={t('courses.files.name')}>
        {(id) => (
          <Input
            id={id}
            autoFocus
            value={filename}
            maxLength={255}
            onChange={(event) => setFilename(event.target.value)}
          />
        )}
      </FormField>
      <RoleAndLocaleFields
        role={role}
        locale={locale}
        courseLocale={courseLocale}
        onRole={setRole}
        onLocale={setLocale}
      />
      {tooLarge ? (
        <p className="text-xs text-destructive" role="alert">
          {t('courses.files.problem.trackTooLarge', { name: file.filename })}
        </p>
      ) : taken !== null ? (
        <p className="flex items-start gap-2 rounded-md bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('courses.files.slotTaken', { name: taken.filename })}
        </p>
      ) : isTrack(role) && !isTrack(file.role) ? (
        <p className="text-xs text-muted-foreground">{t('courses.files.toTrackHint')}</p>
      ) : null}
    </FileDialog>
  );
}
