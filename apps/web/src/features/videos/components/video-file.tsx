import type { Video } from '@amable/api-types';
import { cn, DashboardConfirmDialog } from '@amable/ui';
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
import { Tabs, TabsList, TabsTrigger } from '@amable/ui/ui/tabs';
import { Download, FileVideo, Upload } from 'lucide-react';
import { useState, type DragEvent, type FormEvent } from 'react';
import { FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { ACCEPT, PendingVideo, TransferRow } from '../../courses/components/lesson-video';
import {
  cancelVideoUpload,
  retryVideoUpload,
  useVideoTransfers,
  videoTransferKey,
} from '../../courses/lib/video-uploads';
import { formatDuration, renditionNames, videoFileProblem } from '../../courses/lib/videos';
import { formatSize } from '../../landing/components/media-library';
import {
  fileErrorMessage,
  useStoreVideo,
  useUploadVideoFile,
  useVideos,
  useVideosMutation,
} from '../api/hooks';

/** A video comes from this computer, in parts, or from a link the server downloads. */
export type VideoFileChoice = { readonly file: File } | { readonly url: string };

const isWebUrl = (value: string) => /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(value);

export function VideoFileField({
  onChange,
}: {
  /** null while there is nothing usable. */
  onChange: (choice: VideoFileChoice | null) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [dragging, setDragging] = useState(false);
  const problem = file === null ? null : videoFileProblem(file);
  const offer = (nextMode: 'file' | 'url', nextFile: File | null, nextUrl: string) => {
    if (nextMode === 'url') return onChange(isWebUrl(nextUrl) ? { url: nextUrl } : null);
    onChange(nextFile !== null && videoFileProblem(nextFile) === null ? { file: nextFile } : null);
  };
  const choose = (picked: File | undefined) => {
    if (picked === undefined) return;
    setFile(picked);
    offer('file', picked, url);
  };
  return (
    <div className="grid min-w-0 gap-3">
      <Tabs
        value={mode}
        onValueChange={(value) => {
          const next = value === 'url' ? 'url' : 'file';
          setMode(next);
          offer(next, file, url);
        }}
      >
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="file" className="cursor-pointer">
            {t('videos.file.fromComputer')}
          </TabsTrigger>
          <TabsTrigger value="url" className="cursor-pointer">
            {t('videos.file.fromUrl')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {mode === 'url' ? (
        <FormField
          label={t('videos.file.url')}
          hint={t('videos.file.urlHint')}
          error={url !== '' && !isWebUrl(url) ? t('videos.problem.link') : null}
        >
          {(id) => (
            <Input
              id={id}
              type="url"
              value={url}
              maxLength={2000}
              placeholder="https://"
              onChange={(event) => {
                const next = event.target.value.trim();
                setUrl(next);
                offer('url', file, next);
              }}
            />
          )}
        </FormField>
      ) : (
        <div className="grid min-w-0 gap-1.5">
          <label
            onDragOver={(event: DragEvent) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event: DragEvent) => {
              event.preventDefault();
              setDragging(false);
              choose(event.dataTransfer.files[0]);
            }}
            className={cn(
              'flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed p-6 text-center focus-within:border-primary',
              dragging && 'border-primary bg-primary/5',
            )}
          >
            <FileVideo className="size-7 text-muted-foreground" aria-hidden />
            <span className="max-w-full text-sm font-medium break-words">
              {file === null ? t('videos.file.drop') : file.name}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {file === null ? t('videos.file.formats') : formatSize(file.size)}
            </span>
            <input
              type="file"
              accept={ACCEPT}
              className="sr-only"
              onChange={(event) => {
                choose(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
          {problem === null || file === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {t(`courses.video.problem.${problem}`, { name: file.name })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Starts the upload in the background, or asks the server to download the link. */
export function useSendVideoFile(): (videoId: string, choice: VideoFileChoice) => Promise<void> {
  const { api } = useVideos();
  const upload = useUploadVideoFile();
  const store = useStoreVideo();
  return async (videoId, choice) => {
    if ('file' in choice) upload(videoId, choice.file);
    else store(await api.videos.import(videoId, { url: choice.url }));
  };
}

function ReplaceDialog({ video, onClose }: { video: Video; onClose: () => void }) {
  const { t } = useI18n();
  const send = useSendVideoFile();
  const [choice, setChoice] = useState<VideoFileChoice | null>(null);
  const start = useVideosMutation(
    {
      mutationFn: (picked: VideoFileChoice) => send(video.id, picked),
      invalidate: [],
      onSuccess: onClose,
    },
    fileErrorMessage,
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (choice !== null) start.mutate(choice);
  };
  return (
    <Dialog open onOpenChange={(open) => (open || start.isPending ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>
              {t(video.source === null ? 'videos.file.add' : 'videos.file.replaceTitle')}
            </DialogTitle>
            <DialogDescription>
              {t(video.source === null ? 'videos.file.addBody' : 'videos.file.replaceBody')}
              {video.pending === null ? '' : ` ${t('videos.file.dropsPending')}`}
            </DialogDescription>
          </DialogHeader>
          <VideoFileField onChange={setChoice} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="cursor-pointer"
              disabled={start.isPending}
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              className="cursor-pointer"
              disabled={choice === null || start.isPending}
            >
              {t('videos.file.start')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The file online, the one on its way, "Sostituisci" and the download of the original. */
export function VideoFileCard({ video, writable }: { video: Video; writable: boolean }) {
  const { t } = useI18n();
  const { api } = useVideos();
  const store = useStoreVideo();
  const key = videoTransferKey(video.id, null);
  const transfer = useVideoTransfers(video.id).get(key) ?? null;
  const [replacing, setReplacing] = useState(false);
  const [confirm, setConfirm] = useState<'cancelUpload' | 'dropPending' | null>(null);
  const { source } = video;
  // While this browser sends a file, the pending version of the server is that one.
  const pending = transfer === null ? video.pending : null;
  const retry = useVideosMutation(
    {
      mutationFn: () => api.videos.retry(video.id),
      invalidate: [],
      success: t('courses.video.retried'),
      onSuccess: store,
    },
    fileErrorMessage,
  );
  const drop = useVideosMutation(
    {
      mutationFn: () => api.videos.dropPending(video.id),
      invalidate: [],
      onSuccess: store,
    },
    fileErrorMessage,
  );
  return (
    <SectionCard
      title={t('videos.file.title')}
      actions={
        writable && transfer === null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() => setReplacing(true)}
          >
            <Upload aria-hidden />
            {t(source === null ? 'videos.file.upload' : 'courses.video.replace')}
          </Button>
        ) : null
      }
    >
      <div className="grid min-w-0 gap-3 text-sm">
        {source === null && pending === null && transfer === null ? (
          <p className="text-muted-foreground">{t('videos.file.none')}</p>
        ) : null}
        {source === null ? null : (
          <div className="flex min-w-0 items-start gap-2">
            <div className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate font-medium" title={source.source_filename}>
                {source.source_filename}
              </span>
              <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular-nums">
                {source.duration_s === null ? null : (
                  <span>{formatDuration(source.duration_s)}</span>
                )}
                <span>{renditionNames(source.renditions)}</span>
                <span>{formatSize(source.source_size)}</span>
              </span>
            </div>
            <Button asChild size="icon" variant="ghost" className="size-8 shrink-0">
              <a
                href={api.originalUrl(source.id)}
                download={source.source_filename}
                aria-label={t('videos.file.download')}
                title={t('videos.file.download')}
              >
                <Download aria-hidden />
              </a>
            </Button>
          </div>
        )}
        {transfer === null && pending === null ? null : (
          <div className={cn('grid min-w-0 gap-2', source !== null && 'border-t pt-3')}>
            {source === null ? null : (
              <p className="text-xs text-muted-foreground">{t('videos.file.currentStays')}</p>
            )}
            {transfer !== null ? (
              <TransferRow
                transfer={transfer}
                onRetry={() => retryVideoUpload(key)}
                onCancel={() =>
                  // A refused upload cannot resume: dismissing it needs no confirmation.
                  transfer.error !== null && !transfer.resumable
                    ? cancelVideoUpload(key)
                    : setConfirm('cancelUpload')
                }
              />
            ) : pending === null ? null : (
              <PendingVideo
                summary={pending}
                detail={{ ...pending, transcoder_available: video.transcoder_available }}
                writable={writable}
                retrying={retry.isPending}
                onRetry={pending.source_container === null ? null : () => retry.mutate(undefined)}
                onDelete={() => setConfirm('dropPending')}
              />
            )}
          </div>
        )}
      </div>
      {replacing ? <ReplaceDialog video={video} onClose={() => setReplacing(false)} /> : null}
      <DashboardConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        tone="danger"
        title={
          confirm === 'cancelUpload'
            ? t('courses.video.cancelTitle', { name: transfer?.name ?? '' })
            : t('videos.file.dropTitle')
        }
        description={t(
          confirm === 'cancelUpload'
            ? 'courses.video.cancelBody'
            : source === null
              ? 'videos.file.dropBody'
              : 'videos.file.dropBodyOnline',
        )}
        confirmLabel={t(
          confirm === 'cancelUpload' ? 'courses.video.cancelUpload' : 'courses.action.delete',
        )}
        cancelLabel={t(
          confirm === 'cancelUpload' ? 'courses.video.keepUploading' : 'common.cancel',
        )}
        onConfirm={() => {
          if (confirm === 'cancelUpload') cancelVideoUpload(key);
          if (confirm === 'dropPending') drop.mutate(undefined);
          setConfirm(null);
        }}
      />
    </SectionCard>
  );
}
