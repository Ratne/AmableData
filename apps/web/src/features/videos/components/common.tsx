import type { VideoStatus, VideoSummary } from '@amable/api-types';
import { cn } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Clapperboard, Crosshair, TriangleAlert } from 'lucide-react';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiErrorNotice, CopyButton, Pill, QueryPageState } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { errorMessage, useVideoDates, useVideos } from '../api/hooks';
import type { VideoProblems } from '../lib/definition';
import { PreviewContext } from '../lib/preview-controls';
import { formatTime, parseTime } from '../lib/time';

export function ErrorNotice({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <ApiErrorNotice
      error={error}
      message={errorMessage(t, error)}
      forbiddenTitle={t('videos.error.forbiddenTitle')}
    />
  );
}

export function PageState(props: {
  isPending: boolean;
  error: unknown;
  children: () => ReactNode;
}) {
  return (
    <QueryPageState {...props} skeletons={2} notice={(error) => <ErrorNotice error={error} />} />
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export function Notice({
  tone = 'warning',
  children,
}: {
  tone?: 'warning' | 'danger';
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-md p-2 text-xs',
        tone === 'warning'
          ? 'bg-amber-500/10 text-amber-800 dark:text-amber-200'
          : 'bg-red-500/10 text-red-800 dark:text-red-200',
      )}
      role={tone === 'danger' ? 'alert' : undefined}
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

const STATUS_TONE = {
  empty: 'neutral',
  processing: 'info',
  ready: 'success',
  failed: 'danger',
} as const satisfies Record<VideoStatus, string>;

export function StatusPill({ status }: { status: VideoStatus }) {
  const { t } = useI18n();
  return <Pill tone={STATUS_TONE[status]}>{t(`videos.status.${status}`)}</Pill>;
}

export function ExpiryPill({ at }: { at: string | null }) {
  const { t } = useI18n();
  const { date } = useVideoDates();
  if (at === null) return null;
  const expired = Date.parse(at) <= Date.now();
  return (
    <Pill tone={expired ? 'danger' : 'warning'}>
      {t(expired ? 'videos.expiry.expired' : 'videos.expiry.expires', { date: date(at) })}
    </Pill>
  );
}

/** Address of the image shown before the video starts; null without one. */
function usePosterUrl(): (
  video: Pick<VideoSummary, 'poster_url' | 'poster_file' | 'source_id'>,
) => string | null {
  const { api } = useVideos();
  return (video) => {
    if (video.poster_url !== '') return video.poster_url;
    return video.source_id === null || video.poster_file === null
      ? null
      : api.versionFile(video.source_id, video.poster_file);
  };
}

export function Poster({
  video,
  className,
}: {
  video: Pick<VideoSummary, 'poster_url' | 'poster_file' | 'source_id'>;
  className?: string;
}) {
  const url = usePosterUrl()(video);
  return (
    <span
      className={cn(
        'grid aspect-video shrink-0 place-items-center overflow-hidden rounded-md border bg-muted',
        className,
      )}
    >
      {url === null ? (
        <Clapperboard className="size-4 text-muted-foreground" aria-hidden />
      ) : (
        <img src={url} alt="" loading="lazy" className="size-full object-cover" />
      )}
    </span>
  );
}

/** `id` and message of a field: what the settings schema refuses, in words. */
export function useProblemText(problems: VideoProblems): (path: string) => string | null {
  const { t } = useI18n();
  return (path) => {
    const problem = problems.get(path);
    return problem === undefined ? null : t(`videos.problem.${problem}`);
  };
}

/** A time of the video, typed as `1:05`, with a button that takes the second of the preview. */
export function TimeInput({
  id,
  value,
  onChange,
  placeholder,
  emptyAllowed = false,
  disabled,
  ariaLabel,
}: {
  id?: string;
  value: number | null;
  onChange: (seconds: number | null) => void;
  placeholder?: string;
  /** An empty field means "no time" (null). */
  emptyAllowed?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const preview = useContext(PreviewContext);
  const shown = value === null ? '' : formatTime(value);
  const [text, setText] = useState(shown);
  const empty = text.trim() === '';
  const parsed = empty ? null : parseTime(text);
  const invalid = empty ? !emptyAllowed : parsed === null;
  // Changed from outside (the preview button, another item): the text follows.
  useEffect(() => {
    setText((typed) => (parseTime(typed) === value && typed.trim() !== '' ? typed : shown));
  }, [shown, value]);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Input
        id={id}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        inputMode="text"
        className={cn('h-9 w-24 min-w-0 flex-1 tabular-nums', invalid && 'border-destructive')}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (next.trim() === '') {
            if (emptyAllowed) onChange(null);
            return;
          }
          const seconds = parseTime(next);
          if (seconds !== null) onChange(seconds);
        }}
        onBlur={() => setText(shown)}
      />
      {preview === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-9 shrink-0 cursor-pointer"
          disabled={disabled}
          aria-label={t('videos.time.useCurrent')}
          title={t('videos.time.useCurrent')}
          onClick={() => onChange(Math.round(preview.seconds()))}
        >
          <Crosshair aria-hidden />
        </Button>
      )}
    </div>
  );
}

export function ColorInput({
  id,
  value,
  onChange,
  disabled,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
        disabled={disabled}
        aria-label={t('videos.look.pickColor')}
        className="h-9 w-10 shrink-0 cursor-pointer rounded border bg-transparent disabled:cursor-default disabled:opacity-50"
        onChange={(event) => onChange(event.target.value)}
      />
      <Input
        id={id}
        value={value}
        disabled={disabled}
        maxLength={7}
        className="h-9 min-w-0 font-mono text-xs"
        onChange={(event) => onChange(event.target.value.trim())}
      />
    </div>
  );
}

/** A code to paste elsewhere, with its copy button. */
export function CodeBox({ label, hint, code }: { label: string; hint?: string; code: string }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium">{label}</h4>
        <CopyButton text={code} className="cursor-pointer" />
      </div>
      <pre className="max-h-64 overflow-auto rounded-md border bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap break-all">
        {code}
      </pre>
      {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
