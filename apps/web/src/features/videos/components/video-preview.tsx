import type { VideoReadyConfig } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { Pause, Play } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { formatDuration } from '../../courses/lib/videos';
import {
  PreviewContext,
  usePreviewSecond,
  usePreviewValue,
  type createPreviewControls,
  type PlayerHandle,
} from '../lib/preview-controls';

interface PlayerApi {
  mount(el: HTMLElement, config: VideoReadyConfig, options: { preview: boolean }): PlayerHandle;
}

declare global {
  interface Window {
    amableVideo?: PlayerApi;
  }
}

/** A blob script (allowed by the SPA's 'strict-dynamic' CSP), as the checkout preview does. */
function runScript(code: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const script = document.createElement('script');
    script.src = url;
    script.onload = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    script.onerror = () => reject(new Error('player unavailable'));
    document.head.appendChild(script);
  });
}

let loading: Promise<PlayerApi> | null = null;

/** The real player of the embed code, loaded once; its streaming engine first. */
function loadPlayer(): Promise<PlayerApi> {
  loading ??= import('@amable/video-embed/bundle')
    .then(async ({ VIDEO_BUNDLE, VIDEO_HLS_BUNDLE }) => {
      await runScript(VIDEO_HLS_BUNDLE);
      await runScript(VIDEO_BUNDLE);
      if (window.amableVideo === undefined) throw new Error('player unavailable');
      return window.amableVideo;
    })
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

const DEBOUNCE_MS = 400;

/** The player with the settings being edited: nothing is kept in the browser, no view is counted. */
export function VideoPreview({
  config,
  controls,
}: {
  config: VideoReadyConfig;
  controls: ReturnType<typeof createPreviewControls>;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<PlayerHandle | null>(null);
  /** A paused preview is on its way back to its second after a change. */
  const settling = useRef(false);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const serialized = JSON.stringify(config);

  useEffect(() => {
    let cancelled = false;
    const mount = (api: PlayerApi) => {
      const el = host.current;
      if (cancelled || el === null) return;
      const before = player.current;
      const at = before?.seconds ?? 0;
      const paused = settling.current || (before?.paused ?? true);
      // Once heard or moved, the video stays at the same second with the new settings.
      const resume = before !== null && (paused || !before.muted) && at > 0.5;
      const next = api.mount(
        el,
        { ...(JSON.parse(serialized) as VideoReadyConfig), now: Date.now() },
        { preview: true },
      );
      const media = el.shadowRoot?.querySelector('video') ?? null;
      player.current = next;
      controls.attach(next, media);
      setState('ready');
      settling.current = resume && paused && media !== null;
      if (!resume) return;
      if (paused && media !== null) {
        // It has to play for an instant to show that second again: silently.
        media.volume = 0;
        const off = next.on('time', () => {
          off();
          next.pause();
          media.volume = 1;
          settling.current = false;
        });
      }
      next.seek(at);
    };
    const timer = window.setTimeout(
      () =>
        void loadPlayer()
          .then(mount)
          .catch(() => {
            if (!cancelled) setState('failed');
          }),
      player.current === null ? 0 : DEBOUNCE_MS,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [serialized, controls]);

  useEffect(
    () => () => {
      player.current?.destroy();
      player.current = null;
      controls.attach(null, null);
    },
    [controls],
  );

  const ratio = config.width / config.height;
  return (
    <div className="grid min-w-0 gap-2">
      <div
        className="relative mx-auto w-full"
        // Vertical videos stay on screen with what is below them.
        style={{ maxWidth: `calc(60dvh * ${String(ratio)})` }}
      >
        <div
          ref={host}
          // The links of the page open in the whole window: here that would close the editor.
          onClickCapture={({ nativeEvent }) => {
            const link = nativeEvent.composedPath().find((el) => el instanceof HTMLAnchorElement);
            if (link !== undefined) link.target = '_blank';
          }}
        />
        {state === 'loading' ? (
          <Skeleton className="w-full rounded-lg" style={{ aspectRatio: ratio }} />
        ) : null}
      </div>
      {state === 'failed' ? (
        <p className="text-sm text-muted-foreground">{t('videos.preview.unavailable')}</p>
      ) : (
        <Transport durationS={config.duration_s} />
      )}
    </div>
  );
}

/** Controls of the editor, whatever the player on the pages shows: reach any second. */
function Transport({ durationS }: { durationS: number }) {
  const { t } = useI18n();
  const preview = useContext(PreviewContext);
  const second = usePreviewSecond() ?? 0;
  const paused = usePreviewValue((controls) => controls.paused()) ?? true;
  const Icon = paused ? Play : Pause;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-card px-2 py-1">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-8 shrink-0 cursor-pointer"
        aria-label={t(paused ? 'videos.preview.play' : 'videos.preview.pause')}
        onClick={() => preview?.toggle()}
      >
        <Icon aria-hidden />
      </Button>
      <input
        type="range"
        min={0}
        max={durationS}
        step={0.5}
        value={second}
        aria-label={t('videos.preview.position')}
        aria-valuetext={formatDuration(second)}
        className="min-w-0 flex-1 cursor-pointer accent-primary"
        onChange={(event) => preview?.seek(Number(event.target.value))}
      />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatDuration(second)} / {formatDuration(durationS)}
      </span>
    </div>
  );
}
