import type { CourseLessonDetail, CourseVideoDetail, CourseVideoSummary } from '@amable/api-types';
import type { Locale } from '@amable/i18n/client';
import {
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
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  Clapperboard,
  Info,
  MoreHorizontal,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useI18n } from '../../../i18n';
import { formatSize } from '../../landing/components/media-library';
import {
  courseKeys,
  useCourses,
  useCoursesMutation,
  useLessonFiles,
  useVideo,
  videoErrorMessage,
} from '../api/hooks';
import { languageName } from '../lib/translations';
import {
  cancelVideoUpload,
  retryVideoUpload,
  startVideoUpload,
  useVideoTransfers,
  videoTransferKey,
  type VideoTransfer,
} from '../lib/video-uploads';
import {
  formatDuration,
  knownVideoError,
  renditionNames,
  videoFileProblem,
  videoMoved,
  videoSlots,
  type VideoSlot,
} from '../lib/videos';
import { FormField, SectionCard } from './common';
import { useLocaleLabel } from './lesson-files';
import { VideoPlayer, type PlayerTrack } from './video-player';

/**
 * "Video" of a lesson: one slot for the course language and one per other
 * language. Each slot shows the ready video (with the admin player) and the
 * one on its way: upload with progress, waiting, processing, failure.
 */

const GUIDE = [
  'courses.video.guide.format',
  'courses.video.guide.phone',
  'courses.video.guide.limits',
  'courses.video.guide.processing',
  'courses.video.guide.students',
  'courses.video.guide.quality',
  'courses.video.guide.original',
  'courses.video.guide.languages',
] as const;

export const ACCEPT = 'video/*,.mp4,.m4v,.mov,.webm,.mkv';

type Translate = ReturnType<typeof useI18n>['t'];

/** Refreshes every courses query (lesson, outline, counts); resolves once they are read again. */
function useInvalidateCourses(): () => Promise<void> {
  const { slug } = useCourses();
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: courseKeys.root(slug) }),
    [queryClient, slug],
  );
}

export function LessonVideos({
  lesson,
  courseLocale,
  writable,
}: {
  lesson: CourseLessonDetail;
  /** Language of the course (null while unknown). */
  courseLocale: Locale | null;
  writable: boolean;
}) {
  const { t, locale: uiLocale } = useI18n();
  const { api } = useCourses();
  const transfers = useVideoTransfers(lesson.id);
  const files = useLessonFiles(lesson.id);
  const slots = videoSlots(courseLocale, lesson.videos);
  // The guide starts open while the lesson has no video yet.
  const [guideOpen] = useState(lesson.videos.length === 0);
  const tracks = useMemo<PlayerTrack[]>(
    () =>
      (files.data?.items ?? [])
        .filter((file) => file.role === 'subtitle')
        .map((file) => {
          const locale = file.locale ?? courseLocale;
          return {
            id: file.id,
            src: api.files.contentUrl(file.id),
            srcLang: locale ?? '',
            label: locale === null ? file.filename : languageName(locale, uiLocale, true),
          };
        }),
    [files.data, courseLocale, api, uiLocale],
  );
  return (
    <SectionCard title={t('courses.lesson.video')} className="min-w-0">
      <div className="grid min-w-0 gap-3">
        <details open={guideOpen} className="group rounded-lg border bg-muted/30 text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
            <Info className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">{t('courses.video.guide.title')}</span>
            <ChevronDown
              className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <ul className="grid list-disc gap-1 px-3 pb-3 pl-8 text-muted-foreground">
            {GUIDE.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </details>
        {slots.map((slot) => (
          <VideoSlotCard
            key={slot.locale ?? 'base'}
            lessonId={lesson.id}
            slot={slot}
            courseLocale={courseLocale}
            transfer={transfers.get(videoTransferKey(lesson.id, slot.locale)) ?? null}
            writable={writable}
            tracks={tracks}
          />
        ))}
      </div>
    </SectionCard>
  );
}

type Confirm =
  | { kind: 'delete'; video: CourseVideoSummary }
  | { kind: 'retranscode'; video: CourseVideoSummary }
  | { kind: 'cancelUpload'; transfer: VideoTransfer };

function VideoSlotCard({
  lessonId,
  slot,
  courseLocale,
  transfer,
  writable,
  tracks,
}: {
  lessonId: string;
  slot: VideoSlot;
  courseLocale: Locale | null;
  transfer: VideoTransfer | null;
  writable: boolean;
  tracks: readonly PlayerTrack[];
}) {
  const { t, locale: uiLocale } = useI18n();
  const { api } = useCourses();
  const invalidate = useInvalidateCourses();
  const localeLabel = useLocaleLabel(courseLocale);
  // While this browser sends a video, the server's pending one is that video or the one it replaces.
  const pendingSummary = transfer === null ? slot.pending : null;
  const ready = useVideo(slot.ready?.id ?? null);
  const pending = useVideo(pendingSummary?.id ?? null);
  const [uploading, setUploading] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  // A move seen by the polling (processing → ready, failed, gone) refreshes the lesson and the outline.
  const moved = videoMoved(pendingSummary, pending.data);
  useEffect(() => {
    if (moved) void invalidate();
  }, [moved, invalidate]);

  const retry = useCoursesMutation(
    {
      mutationFn: (id: string) => api.videos.retry(id),
      success: t('courses.video.retried'),
    },
    videoErrorMessage,
  );
  const retranscode = useCoursesMutation(
    {
      mutationFn: (id: string) => api.videos.retranscode(id),
      success: t('courses.video.retranscoded'),
    },
    videoErrorMessage,
  );
  const remove = useCoursesMutation(
    {
      mutationFn: (id: string) => api.videos.remove(id),
      success: t('courses.video.deleted'),
    },
    videoErrorMessage,
  );

  const start = (file: File) =>
    startVideoUpload({
      lessonId,
      locale: slot.locale,
      file,
      uploader: api.videos.uploader(lessonId, slot.locale),
      discard: (videoId) => api.videos.remove(videoId),
      onUploaded: () => {
        toast.success(t('courses.video.uploaded', { name: file.name }));
        return invalidate();
      },
      onChanged: () => void invalidate(),
    });

  // A video saved in what is now the course language.
  const clash = slot.locale !== null && slot.locale === courseLocale ? slot.locale : null;
  const empty = slot.ready === null && pendingSummary === null && transfer === null;

  return (
    <section
      className="grid min-w-0 gap-3 rounded-lg border p-3"
      aria-label={t('courses.video.slot', { language: localeLabel(slot.locale) })}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h4 className="min-w-0 truncate text-sm font-medium">{localeLabel(slot.locale)}</h4>
        {writable && transfer === null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() => setUploading(true)}
          >
            <Upload aria-hidden />
            {empty ? t('courses.video.upload') : t('courses.video.replace')}
          </Button>
        ) : null}
      </div>
      {clash !== null ? (
        <Notice tone="warning">
          {t('courses.video.baseClash', { language: languageName(clash, uiLocale) })}
        </Notice>
      ) : null}
      {empty ? <p className="text-sm text-muted-foreground">{t('courses.video.empty')}</p> : null}
      {slot.ready !== null ? (
        <ReadyVideo
          // A new ready video starts from its poster, with a fresh player.
          key={slot.ready.id}
          summary={slot.ready}
          detail={ready.data}
          tracks={tracks}
          menu={
            writable ? (
              <VideoMenu label={ready.data?.source_filename ?? t('courses.lesson.video')}>
                {/* Not while this browser uploads to the slot: the server would discard that upload. */}
                {transfer === null ? (
                  <DashboardMenuItem
                    onSelect={() =>
                      slot.ready && setConfirm({ kind: 'retranscode', video: slot.ready })
                    }
                  >
                    <RefreshCw aria-hidden /> {t('courses.video.retranscode')}
                  </DashboardMenuItem>
                ) : null}
                <DashboardMenuItem
                  className="text-destructive"
                  onSelect={() => slot.ready && setConfirm({ kind: 'delete', video: slot.ready })}
                >
                  <Trash2 aria-hidden /> {t('courses.action.delete')}
                </DashboardMenuItem>
              </VideoMenu>
            ) : null
          }
        />
      ) : null}
      {transfer !== null || pendingSummary !== null ? (
        <div className="grid min-w-0 gap-2">
          {slot.ready !== null ? (
            <p className="text-xs font-medium text-muted-foreground">
              {t('courses.video.replacement')}
            </p>
          ) : null}
          {transfer !== null ? (
            <TransferRow
              transfer={transfer}
              onRetry={() => retryVideoUpload(transfer.key)}
              onCancel={() =>
                // A refused upload cannot resume: dismissing it needs no confirmation.
                transfer.error !== null && !transfer.resumable
                  ? cancelVideoUpload(transfer.key)
                  : setConfirm({ kind: 'cancelUpload', transfer })
              }
            />
          ) : pendingSummary !== null ? (
            <PendingVideo
              summary={pendingSummary}
              detail={pending.data}
              writable={writable}
              retrying={retry.isPending}
              onRetry={() => retry.mutate(pendingSummary.id)}
              onDelete={() => setConfirm({ kind: 'delete', video: pendingSummary })}
            />
          ) : null}
        </div>
      ) : null}
      {uploading ? (
        <VideoUploadDialog
          language={localeLabel(slot.locale)}
          replacesReady={slot.ready !== null}
          discards={pendingSummary !== null}
          onClose={() => setUploading(false)}
          onStart={(file) => {
            setUploading(false);
            start(file);
          }}
        />
      ) : null}
      <DashboardConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        tone={confirm?.kind === 'retranscode' ? 'default' : 'danger'}
        cancelLabel={
          confirm?.kind === 'cancelUpload' ? t('courses.video.keepUploading') : t('common.cancel')
        }
        {...confirmTexts(t, confirm, pendingSummary !== null)}
        onConfirm={() => {
          if (confirm?.kind === 'delete') remove.mutate(confirm.video.id);
          if (confirm?.kind === 'retranscode') retranscode.mutate(confirm.video.id);
          if (confirm?.kind === 'cancelUpload') cancelVideoUpload(confirm.transfer.key);
          setConfirm(null);
        }}
      />
    </section>
  );
}

function confirmTexts(
  t: Translate,
  confirm: Confirm | null,
  hasPending: boolean,
): { title: string; description: string; confirmLabel: string } {
  if (confirm?.kind === 'retranscode') {
    const discards = hasPending ? ` ${t('courses.video.discards')}` : '';
    return {
      title: t('courses.video.retranscodeTitle'),
      description: `${t('courses.video.retranscodeBody')}${discards}`,
      confirmLabel: t('courses.video.retranscode'),
    };
  }
  if (confirm?.kind === 'cancelUpload') {
    return {
      title: t('courses.video.cancelTitle', { name: confirm.transfer.name }),
      description: t('courses.video.cancelBody'),
      confirmLabel: t('courses.video.cancelUpload'),
    };
  }
  return {
    title: t('courses.video.deleteTitle'),
    description: t(
      confirm?.kind === 'delete' && confirm.video.status === 'ready'
        ? 'courses.video.deleteReadyBody'
        : 'courses.video.deletePendingBody',
    ),
    confirmLabel: t('courses.action.delete'),
  };
}

function Notice({ tone, children }: { tone: 'warning' | 'danger'; children: ReactNode }) {
  return (
    <p
      className={
        tone === 'warning'
          ? 'flex items-start gap-2 rounded-md bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200'
          : 'flex items-start gap-2 rounded-md bg-red-500/10 p-2 text-xs text-red-800 dark:text-red-200'
      }
      role={tone === 'danger' ? 'alert' : undefined}
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function VideoMenu({ label, children }: { label: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <DashboardMenu>
      <DashboardMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 cursor-pointer"
          aria-label={t('courses.action.more', { title: label })}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DashboardMenuTrigger>
      <DashboardMenuContent align="end">{children}</DashboardMenuContent>
    </DashboardMenu>
  );
}

function useCost(): (usd: number) => string {
  const { formatLocale } = useI18n();
  return useMemo(() => {
    const format = new Intl.NumberFormat(formatLocale, {
      style: 'currency',
      currency: 'USD',
      maximumSignificantDigits: 2,
    });
    return (usd: number) => format.format(usd);
  }, [formatLocale]);
}

function ReadyVideo({
  summary,
  detail,
  tracks,
  menu,
}: {
  summary: CourseVideoSummary;
  detail: CourseVideoDetail | undefined;
  tracks: readonly PlayerTrack[];
  menu: ReactNode;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const cost = useCost();
  const [playing, setPlaying] = useState(false);
  const poster =
    detail?.poster_file == null ? null : api.videos.fileUrl(summary.id, detail.poster_file);
  return (
    <div className="grid min-w-0 gap-2">
      {playing ? (
        <VideoPlayer
          src={api.videos.fileUrl(summary.id, 'master.m3u8')}
          poster={poster}
          tracks={tracks}
        />
      ) : (
        <button
          type="button"
          className="group relative grid aspect-video w-full cursor-pointer place-items-center overflow-hidden rounded-md bg-muted"
          onClick={() => setPlaying(true)}
          aria-label={t('courses.video.play', { name: detail?.source_filename ?? '' })}
        >
          {poster !== null ? (
            <img src={poster} alt="" className="absolute inset-0 size-full object-contain" />
          ) : (
            <Clapperboard className="absolute size-10 text-muted-foreground" aria-hidden />
          )}
          <span className="relative grid size-12 place-items-center rounded-full bg-black/60 text-white transition-transform group-hover:scale-110">
            <Play className="ml-0.5 size-5" aria-hidden />
          </span>
        </button>
      )}
      <div className="flex min-w-0 items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5 text-xs text-muted-foreground">
          {detail === undefined ? (
            <Skeleton className="h-4 w-40" />
          ) : (
            <>
              <span className="truncate text-sm font-medium text-foreground">
                {detail.source_filename}
              </span>
              <span className="flex min-w-0 flex-wrap gap-x-2">
                <span className="text-emerald-700 dark:text-emerald-300">
                  {t('courses.video.status.ready')}
                </span>
                {detail.duration_s === null ? null : (
                  <span className="tabular-nums">{formatDuration(detail.duration_s)}</span>
                )}
                <span>{renditionNames(detail.renditions)}</span>
                <span className="tabular-nums">{formatSize(detail.source_size)}</span>
              </span>
              {detail.compute_s === null ? null : (
                <span>
                  {detail.estimated_cost_usd === null
                    ? t('courses.video.processedIn', { time: formatDuration(detail.compute_s) })
                    : t('courses.video.processedInCost', {
                        time: formatDuration(detail.compute_s),
                        cost: cost(detail.estimated_cost_usd),
                      })}
                </span>
              )}
            </>
          )}
        </div>
        {menu}
      </div>
    </div>
  );
}

/** A video this browser is sending (also in the Videos module). */
export function TransferRow({
  transfer,
  onRetry,
  onCancel,
}: {
  transfer: VideoTransfer;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const percent = Math.floor(transfer.progress * 100);
  const failed = transfer.error !== null;
  const dismiss = failed && !transfer.resumable;
  return (
    <div className="grid min-w-0 gap-1.5 text-sm" aria-live="polite">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{transfer.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatSize(transfer.size)}
        </span>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7 shrink-0 cursor-pointer"
          aria-label={t(dismiss ? 'courses.files.dismiss' : 'courses.video.cancelUpload')}
          title={t(dismiss ? 'courses.files.dismiss' : 'courses.video.cancelUpload')}
          onClick={onCancel}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      <progress
        className="h-2 w-full accent-primary"
        max={1}
        value={transfer.progress}
        aria-label={t('courses.files.progress', { name: transfer.name })}
      />
      {failed ? (
        <div className="grid gap-1.5">
          <Notice tone="danger">
            {transfer.resumable
              ? t('courses.video.uploadStopped', { percent })
              : videoErrorMessage(t, transfer.error)}
          </Notice>
          {transfer.resumable ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit cursor-pointer"
              onClick={onRetry}
            >
              <RotateCcw aria-hidden /> {t('courses.video.resume')}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground tabular-nums">
          {t('courses.video.status.uploading', { percent })}
        </p>
      )}
    </div>
  );
}

/** A video on its way on the server, or the one that failed (also in the Videos module). */
export function PendingVideo({
  summary,
  detail,
  writable,
  retrying,
  onRetry,
  onDelete,
}: {
  summary: Pick<CourseVideoSummary, 'status' | 'progress'>;
  detail:
    | Pick<
        CourseVideoDetail,
        'status' | 'progress' | 'error' | 'source_filename' | 'attempts' | 'transcoder_available'
      >
    | undefined;
  writable: boolean;
  retrying: boolean;
  /** null: nothing to process again (the file never arrived). */
  onRetry: (() => void) | null;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  // The detail is fresher (read again every few seconds); the lesson's summary until it arrives.
  const status = detail?.status ?? summary.status;
  const progress = detail?.progress ?? summary.progress;
  const error = detail?.error ?? null;
  const known = knownVideoError(error);
  const percent = Math.floor((progress ?? 0) * 100);
  return (
    <div className="grid min-w-0 gap-1.5 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        {detail === undefined ? (
          <Skeleton className="h-4 min-w-0 flex-1" />
        ) : (
          <span className="min-w-0 flex-1 truncate">{detail.source_filename}</span>
        )}
        {writable ? (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 shrink-0 cursor-pointer"
            aria-label={t('courses.action.delete')}
            title={t('courses.action.delete')}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" aria-hidden />
          </Button>
        ) : null}
      </div>
      {status === 'processing' ? (
        <>
          <progress
            className="h-2 w-full accent-primary"
            max={1}
            value={progress ?? 0}
            aria-label={t('courses.video.status.processing', { percent })}
          />
          <p className="text-xs text-muted-foreground tabular-nums">
            {t('courses.video.status.processing', { percent })}
            {detail !== undefined && detail.attempts > 1
              ? ` · ${t('courses.video.attempt', { attempt: detail.attempts })}`
              : ''}
          </p>
        </>
      ) : status === 'queued' ? (
        <>
          <p className="text-xs text-muted-foreground">{t('courses.video.status.queued')}</p>
          {detail?.transcoder_available === false ? (
            <Notice tone="warning">{t('courses.video.error.unavailable')}</Notice>
          ) : null}
        </>
      ) : status === 'importing' ? (
        <>
          <progress
            className="h-2 w-full accent-primary"
            max={1}
            value={progress ?? undefined}
            aria-label={t('courses.video.status.importing')}
          />
          <p className="text-xs text-muted-foreground tabular-nums">
            {progress === null
              ? t('courses.video.status.importing')
              : t('courses.video.status.importingPercent', { percent })}
          </p>
        </>
      ) : status === 'uploading' ? (
        <p className="text-xs text-muted-foreground">{t('courses.video.status.interrupted')}</p>
      ) : status === 'failed' ? (
        <div className="grid gap-1.5">
          <Notice tone={known === 'unavailable' ? 'warning' : 'danger'}>
            {known === null ? (
              <>
                {t('courses.video.status.failed')}
                {error === null ? null : (
                  <span className="mt-0.5 block font-mono text-[11px] opacity-80">{error}</span>
                )}
              </>
            ) : (
              t(`courses.video.error.${known}`)
            )}
          </Notice>
          {writable && onRetry !== null ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit cursor-pointer"
              disabled={retrying}
              onClick={onRetry}
            >
              <RotateCcw aria-hidden /> {t('courses.video.retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function VideoUploadDialog({
  language,
  replacesReady,
  discards,
  onClose,
  onStart,
}: {
  language: string;
  replacesReady: boolean;
  /** The slot has a video on its way that the upload discards. */
  discards: boolean;
  onClose: () => void;
  onStart: (file: File) => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const problem = file === null ? null : videoFileProblem(file);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (file !== null && problem === null) onStart(file);
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{t('courses.video.uploadTitle', { language })}</DialogTitle>
            <DialogDescription>{t('courses.video.uploadBody')}</DialogDescription>
          </DialogHeader>
          <FormField
            label={t('courses.video.file')}
            error={
              problem === null || file === null
                ? null
                : t(`courses.video.problem.${problem}`, { name: file.name })
            }
          >
            {(id) => (
              <div className="grid min-w-0 gap-2">
                <input
                  ref={input}
                  id={id}
                  type="file"
                  accept={ACCEPT}
                  className="sr-only"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit cursor-pointer"
                  onClick={() => input.current?.click()}
                >
                  <Upload aria-hidden />
                  {file === null ? t('courses.video.pick') : t('courses.video.pickOther')}
                </Button>
                {file !== null ? (
                  <p className="flex min-w-0 justify-between gap-2 text-sm">
                    <span className="truncate">{file.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatSize(file.size)}
                    </span>
                  </p>
                ) : null}
              </div>
            )}
          </FormField>
          {replacesReady ? <Notice tone="warning">{t('courses.video.keepsReady')}</Notice> : null}
          {discards ? <Notice tone="warning">{t('courses.video.discards')}</Notice> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={file === null || problem !== null}>
              {t('courses.video.uploadSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
