import type Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { playbackMode, qualityLevels, type QualityLevel } from '../lib/videos';
import { Choice } from './common';

/**
 * Admin preview of a processed lesson video (HLS from the same origin, the
 * session cookie authenticates every request). The player library is in the
 * bundle, in its own chunk loaded on the first play, never from a CDN; no
 * worker (the page policy allows none). Where Media Source Extensions are
 * missing the browser plays HLS itself, without the quality choice.
 */

export interface PlayerTrack {
  readonly id: string;
  readonly src: string;
  readonly srcLang: string;
  readonly label: string;
}

export function VideoPlayer({
  src,
  poster,
  tracks,
}: {
  /** URL of `master.m3u8`. */
  src: string;
  poster: string | null;
  /** WebVTT subtitles of the lesson. */
  tracks: readonly PlayerTrack[];
}) {
  const { t } = useI18n();
  const video = useRef<HTMLVideoElement>(null);
  const player = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<readonly QualityLevel[]>([]);
  const [chosen, setChosen] = useState(-1);
  const [playing, setPlaying] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const media = video.current;
    if (media === null) return undefined;
    let stopped = false;
    let hls: Hls | null = null;
    const fail = () => setFailed(true);
    import('hls.js')
      .then(({ default: Player }) => {
        if (stopped) return;
        const mode = playbackMode({
          mse: Player.isSupported(),
          nativeHls: media.canPlayType('application/vnd.apple.mpegurl') !== '',
        });
        if (mode === 'native') {
          media.addEventListener('error', fail);
          media.src = src;
          return;
        }
        if (mode === 'none') {
          setFailed(true);
          return;
        }
        const instance = new Player({ enableWorker: false });
        hls = instance;
        player.current = instance;
        instance.on(Player.Events.MANIFEST_PARSED, (_event, data) =>
          setLevels(qualityLevels(data.levels)),
        );
        instance.on(Player.Events.LEVEL_SWITCHED, (_event, data) => setPlaying(data.level));
        instance.on(Player.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          setFailed(true);
          setLevels([]);
          hls = null;
          player.current = null;
          instance.destroy();
        });
        instance.loadSource(src);
        instance.attachMedia(media);
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
      hls?.destroy();
      player.current = null;
      media.removeEventListener('error', fail);
      media.removeAttribute('src');
    };
  }, [src]);

  const current = levels.find((level) => level.index === playing);
  return (
    <div className="grid min-w-0 gap-2">
      <video
        ref={video}
        controls
        autoPlay
        playsInline
        preload="metadata"
        poster={poster ?? undefined}
        className="aspect-video max-h-[70vh] w-full rounded-md bg-black"
      >
        {tracks.map((track) => (
          <track
            key={track.id}
            kind="subtitles"
            src={track.src}
            srcLang={track.srcLang || undefined}
            label={track.label}
          />
        ))}
      </video>
      {failed ? (
        <p className="text-xs text-destructive" role="alert">
          {t('courses.video.playerFailed')}
        </p>
      ) : null}
      {levels.length > 1 ? (
        <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">{t('courses.video.quality')}</span>
          <Choice
            value={String(chosen)}
            className="h-8 w-auto min-w-32"
            options={[
              {
                value: '-1',
                label:
                  current === undefined
                    ? t('courses.video.qualityAuto')
                    : t('courses.video.qualityAutoNow', { quality: current.label }),
              },
              ...levels.map((level) => ({ value: String(level.index), label: level.label })),
            ]}
            onChange={(value) => {
              const index = Number(value ?? '-1');
              setChosen(index);
              if (player.current !== null) player.current.currentLevel = index;
            }}
          />
        </label>
      ) : null}
    </div>
  );
}
