import { interpolate } from '@amable/i18n/locale';
import Hls from 'hls.js/light';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PortalProgressInput, PortalProgressState, PortalTrack, PortalVideo } from '../types';
import { formatDuration } from './format';
import { videoChanged } from './api';
import { chapterTrack, localeName } from './locale';
import {
  progressBody,
  resumePoint,
  seeked,
  sent,
  shouldSend,
  tickDue,
  unsent,
  WATCH_START,
  watched,
  type WatchState,
} from './progress';
import {
  nativeRenewalDue,
  playbackMode,
  qualityLevels,
  qualityOptions,
  signedQuery,
  videoUrlsExpiring,
  withSignedQuery,
  type QualityLevel,
} from './quality';
import { useApp } from './shared';

type ReadyVideo = Extract<PortalVideo, { status: 'ready' }>;

/**
 * How this browser plays HLS: the bundled player where Media Source or
 * Managed Media Source works, else natively (iPhones before iOS 17.1), else
 * not at all. Also decides, at start, whether the lessons ask for the
 * fallback video URLs of the native players (`PortalApi` `nativeHls`).
 */
export function browserPlaybackMode(
  element: Pick<HTMLMediaElement, 'canPlayType'> = document.createElement('video'),
): ReturnType<typeof playbackMode> {
  return playbackMode({
    mse: Hls.isSupported(),
    nativeHls: element.canPlayType('application/vnd.apple.mpegurl') !== '',
  });
}

/**
 * Lesson player. The HLS files come from the portal host with signed URLs
 * bound to the session cookie (spec §4.7): the bundled player (Media Source
 * or Managed Media Source) fetches them same-origin, so the cookie always
 * goes along. No worker (`enableWorker: false`). Where neither exists the
 * browser plays HLS itself (old iPhones), without the quality menu, with the
 * fallback URLs that need no cookie (the app asked for them, `nativeHls`).
 * Subtitles and chapters are WebVTT files of the lesson (`<track>`).
 *
 * The signed URLs last 2 hours: a request made when they are about to expire
 * (a long lesson, a long pause) first asks the lesson again (`renew`) and goes
 * out with the fresh query, without stopping the video. The fallback URLs
 * last 1 hour: when the native player stops with an error once they ran out,
 * it gets fresh ones and goes on from the same point.
 *
 * Progress (spec §6): the seconds really played go to the core every 30 s of
 * playback, on pause and at the end; when the page is hidden, closed or left
 * a last call goes out with `keepalive`. The video starts again from the
 * lesson's resume point, with "Start over".
 */
export function Player({
  lessonId,
  video,
  tracks,
  resume,
  renew,
  onRetry,
  onProgress,
}: {
  lessonId: string;
  video: ReadyVideo;
  tracks: readonly PortalTrack[];
  /** `progress.resume_s` of the lesson. */
  resume: number | null;
  /** Fresh signed URLs of this video (the lesson asked again), or null. */
  renew: () => Promise<ReadyVideo | null>;
  /** Loads the lesson again after a playback failure or when the lesson has another video. */
  onRetry: () => void;
  /** The state of the lesson and course after a progress call (`sentAt`: `performance.now()` of the call). */
  onProgress: (state: PortalProgressState, sentAt: number) => void;
}) {
  const app = useApp();
  const { strings: s, locale, api } = app;
  const media = useRef<HTMLVideoElement>(null);
  const chaptersTrack = useRef<HTMLTrackElement>(null);
  const player = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<readonly QualityLevel[]>([]);
  const [chosen, setChosen] = useState(-1);
  const [playing, setPlaying] = useState<number | null>(null);
  const [problem, setProblem] = useState<'failed' | 'unsupported' | null>(null);
  const [chapters, setChapters] = useState<ReadonlyArray<{ start: number; title: string }>>([]);
  const chapterFile = chapterTrack(tracks, locale);
  const signed = useRef({ query: signedQuery(video.master), expiresAt: video.expires_at });
  const renewal = useRef(renew);
  renewal.current = renew;
  const progressed = useRef(onProgress);
  progressed.current = onProgress;
  const reload = useRef(onRetry);
  reload.current = onRetry;
  const startAt = useRef(resumePoint(resume, video.duration_s));
  const [resumed, setResumed] = useState(startAt.current);

  // Declared before the player effect: on unmount it reads the position before the source goes.
  useEffect(() => {
    const element = media.current;
    if (element === null) return undefined;
    let watch: WatchState = WATCH_START;
    let lastSent: number | null = null;
    const send = (reason: PortalProgressInput['reason'], leaving = false) => {
      const position = element.currentTime;
      if (!shouldSend(reason, watch.pending, position, lastSent)) return;
      const body = progressBody({
        videoId: video.id,
        position,
        pending: watch.pending,
        duration: element.duration,
        fallback: video.duration_s,
        reason,
      });
      if (body === null) return;
      watch = sent(watch);
      lastSent = position;
      if (leaving) {
        api.progressOnLeave(lessonId, body);
        return;
      }
      const sentAt = performance.now();
      void api.progress(lessonId, body).then((answer) => {
        if (answer.ok) progressed.current(answer.value, sentAt);
        else if (answer.failure.status === 401) app.sessionLost();
        // The lesson has another video now: load it again, this one's seconds cannot be saved.
        else if (videoChanged(answer.failure)) reload.current();
        else watch = unsent(watch, body.watched_delta_s);
      });
    };
    const onTime = () => {
      watch = watched(watch, {
        time: element.currentTime,
        playing: !element.paused && !element.ended,
        seeking: element.seeking,
        rate: element.playbackRate,
      });
      if (tickDue(watch)) send('tick');
    };
    const onSeeking = () => {
      watch = seeked(watch);
    };
    // The end also pauses the video: that call is the `ended` one.
    const onPause = () => {
      if (!element.ended) send('pause');
    };
    const onEnded = () => {
      send('ended');
      setResumed(null);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') send('hidden', true);
    };
    const onPageHide = () => send('hidden', true);
    element.addEventListener('timeupdate', onTime);
    element.addEventListener('seeking', onSeeking);
    element.addEventListener('pause', onPause);
    element.addEventListener('ended', onEnded);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      element.removeEventListener('timeupdate', onTime);
      element.removeEventListener('seeking', onSeeking);
      element.removeEventListener('pause', onPause);
      element.removeEventListener('ended', onEnded);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      // Leaving the lesson inside the app (another page, another lesson).
      send('hidden', true);
    };
  }, [lessonId, video.id]);

  useEffect(() => {
    const element = media.current;
    if (element === null) return undefined;
    setProblem(null);
    setLevels([]);
    setPlaying(null);
    setChosen(-1);
    const mode = browserPlaybackMode(element);
    if (mode === 'none') {
      setProblem('unsupported');
      return undefined;
    }
    const failed = () => setProblem('failed');
    const start = startAt.current;
    if (mode === 'native') {
      let expiresAt = video.expires_at;
      let renewedAt = 0;
      let active = true;
      let goOn: (() => void) | null = null;
      // Read when the metadata arrives: "Start over" may have dropped the resume point.
      const resumeNative = () => {
        if (startAt.current !== null) element.currentTime = startAt.current;
      };
      const onError = () => {
        const now = Date.now() / 1000;
        if (!nativeRenewalDue(expiresAt, now, renewedAt)) {
          failed();
          return;
        }
        renewedAt = now;
        const position = element.currentTime;
        void renewal.current().then(
          (next) => {
            if (!active) return;
            if (next === null) {
              failed();
              return;
            }
            expiresAt = next.expires_at;
            goOn = () => {
              element.currentTime = position;
              void element.play().catch(() => undefined);
            };
            element.addEventListener('loadedmetadata', goOn, { once: true });
            element.src = next.master;
          },
          () => {
            if (active) failed();
          },
        );
      };
      element.addEventListener('error', onError);
      element.addEventListener('loadedmetadata', resumeNative, { once: true });
      element.src = video.master;
      return () => {
        active = false;
        element.removeEventListener('error', onError);
        element.removeEventListener('loadedmetadata', resumeNative);
        if (goOn !== null) element.removeEventListener('loadedmetadata', goOn);
        element.removeAttribute('src');
      };
    }
    signed.current = { query: signedQuery(video.master), expiresAt: video.expires_at };
    let renewing: Promise<void> | null = null;
    const fresh = async (): Promise<void> => {
      if (!videoUrlsExpiring(signed.current.expiresAt, Date.now() / 1000)) return;
      renewing ??= renewal
        .current()
        .then((next) => {
          if (next !== null) {
            signed.current = { query: signedQuery(next.master), expiresAt: next.expires_at };
          }
        })
        .catch(() => undefined)
        .finally(() => {
          renewing = null;
        });
      await renewing;
    };
    const hls = new Hls({
      enableWorker: false,
      // The resume point of the lesson (-1: the player's default start).
      startPosition: start ?? -1,
      // Awaited by the player before it opens the request.
      xhrSetup: async (xhr, url) => {
        await fresh();
        xhr.open('GET', withSignedQuery(url, signed.current.query), true);
      },
    });
    player.current = hls;
    let recovered = false;
    hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => setLevels(qualityLevels(data.levels)));
    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => setPlaying(data.level));
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
        recovered = true;
        hls.recoverMediaError();
        return;
      }
      failed();
      setLevels([]);
      player.current = null;
      hls.destroy();
    });
    hls.loadSource(video.master);
    hls.attachMedia(element);
    return () => {
      hls.destroy();
      player.current = null;
      element.removeAttribute('src');
    };
  }, [video.master]);

  useEffect(() => {
    const element = chaptersTrack.current;
    setChapters([]);
    if (element === null) return undefined;
    const read = () => {
      const cues = Array.from(element.track.cues ?? []);
      setChapters(
        cues
          .map((cue) => ({ start: cue.startTime, title: (cue as VTTCue).text.trim() }))
          .filter((chapter) => chapter.title !== ''),
      );
    };
    // Hidden: the browser loads the cues without drawing them.
    element.track.mode = 'hidden';
    element.addEventListener('load', read);
    if (element.readyState === 2) read();
    return () => element.removeEventListener('load', read);
  }, [chapterFile?.url]);

  const seek = (start: number) => {
    const element = media.current;
    if (element === null) return;
    element.currentTime = start;
    void element.play().catch(() => undefined);
    element.focus();
  };

  const ratio =
    video.width !== null && video.height !== null && video.width > 0 && video.height > 0
      ? `${String(video.width)} / ${String(video.height)}`
      : '16 / 9';

  return (
    <div class="pt-player">
      <video
        ref={media}
        class="pt-video"
        style={{ aspectRatio: ratio }}
        controls
        playsInline
        preload="metadata"
        poster={video.poster ?? undefined}
      >
        {tracks
          .filter((track) => track.kind === 'subtitles')
          .map((track) => (
            <track
              key={track.id}
              kind="subtitles"
              src={track.url}
              srcLang={track.locale}
              label={localeName(track.locale)}
            />
          ))}
        {chapterFile === null ? null : (
          <track
            key={chapterFile.id}
            ref={chaptersTrack}
            kind="chapters"
            src={chapterFile.url}
            srcLang={chapterFile.locale}
          />
        )}
      </video>
      {resumed === null ? null : (
        <p class="pt-resume" role="status">
          <span>{interpolate(s.resumedAt, { time: formatDuration(resumed) ?? '' })}</span>
          <button
            type="button"
            class="pt-link"
            onClick={() => {
              const element = media.current;
              startAt.current = null;
              // Before the first data the player would still jump to its start position.
              if (element !== null && element.readyState === 0) player.current?.startLoad(0);
              if (element !== null) {
                element.currentTime = 0;
                // The notice and its button go away: the focus moves to the video.
                element.focus();
              }
              setResumed(null);
            }}
          >
            {s.restart}
          </button>
        </p>
      )}
      {problem === null ? null : (
        <div class="pt-alert err" role="alert" style={{ marginTop: '10px' }}>
          <p style={{ margin: 0 }}>{problem === 'failed' ? s.videoFailed : s.videoUnsupported}</p>
          {problem === 'failed' ? (
            <button
              type="button"
              class="pt-link"
              onClick={onRetry}
              style={{ minHeight: 0, paddingBottom: 0 }}
            >
              {s.retry}
            </button>
          ) : null}
        </div>
      )}
      {levels.length > 1 ? (
        <div class="pt-player-bar">
          <label>
            <span>{s.quality}</span>
            <select
              class="pt-select"
              value={String(chosen)}
              onChange={(event) => {
                const index = Number(event.currentTarget.value);
                setChosen(index);
                if (player.current !== null) player.current.currentLevel = index;
              }}
            >
              {qualityOptions(levels, playing, {
                auto: s.qualityAuto,
                autoNow: (quality) => interpolate(s.qualityAutoNow, { quality }),
              }).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {chapters.length > 0 ? (
        <nav class="pt-section" aria-label={s.chapters}>
          <h2>{s.chapters}</h2>
          <ol class="pt-chapters">
            {chapters.map((chapter) => (
              <li key={`${String(chapter.start)}-${chapter.title}`}>
                <button type="button" onClick={() => seek(chapter.start)}>
                  <time>{formatDuration(chapter.start)}</time>
                  <span>{chapter.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
    </div>
  );
}
