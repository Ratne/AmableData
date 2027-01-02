import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks';
import type { VideoController } from './controller';
import { Cta, textOf, type Surroundings } from './Cta';
import { Icon, type IconName } from './icons';
import { barShare, clock, currentChapter } from './timeline';

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
/** The controls go away this long after the last movement. */
const QUIET_MS = 2600;
const NOTICE_MS = 5000;

/** The interface of one video: picture, questions over it, controls, calls to action, chapters. */
export function Player({ video, around }: { video: VideoController; around: Surroundings }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => video.subscribe(() => redraw(undefined)), [video]);
  const stage = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [awake, wake] = useAwake();
  const [full, toggleFull] = useFullscreen(around.host);
  useLayoutEffect(() => {
    screen.current?.prepend(video.media);
  }, [video]);

  const { state } = video;
  const { phase, seconds } = state;
  const { controls, chapters } = video.config.definition;
  const s = around.strings;
  const moving = phase === 'playing' || phase === 'preview';
  const ctas = video.ctas();
  const panels = ctas.filter((cta) => cta.placement !== 'below');
  // Out of the way of the question, still there: a form keeps what was written.
  const over = phase === 'away' ? [] : panels;
  // A panel with its own buttons: the controls would cover them.
  const asking =
    phase === 'away' ||
    (phase === 'paused' &&
      state.byVisitor &&
      video.config.definition.exit.enabled &&
      over.length === 0);
  const active =
    video.started && !asking && phase !== 'preview' && (!moving || awake || state.waiting);

  /** From a button that goes away: the keyboard stays on the player. */
  const act = (fn: () => void) => (event: Event) => {
    event.stopPropagation();
    fn();
    stage.current?.focus({ preventScroll: true });
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.target !== stage.current || event.ctrlKey || event.metaKey || event.altKey) return;
    const jump = (by: number) => {
      if (video.canSeek) video.seek(video.state.seconds + by);
      else if (by < 0 && controls.rewind) video.seek(video.state.seconds - 10);
    };
    const keys: Record<string, () => void> = {
      ' ': () => (phase !== 'playing' || controls.play ? video.toggle() : undefined),
      k: () => (phase !== 'playing' || controls.play ? video.toggle() : undefined),
      m: () => (controls.volume ? video.setMuted(!state.muted) : undefined),
      f: () => (controls.fullscreen ? toggleFull() : undefined),
      ArrowLeft: () => jump(-5),
      ArrowRight: () => jump(5),
    };
    const run = keys[event.key];
    if (run === undefined) return;
    event.preventDefault();
    wake();
    run();
  };

  return (
    <div class="av-root">
      <div
        ref={stage}
        class={`av-stage${active ? ' av-active' : ''}${video.started ? '' : ' av-idle'}`}
        role="region"
        aria-label={s.player}
        tabIndex={0}
        onKeyDown={onKey}
        onPointerMove={wake}
        onPointerDown={wake}
        onFocusCapture={wake}
      >
        <div
          ref={screen}
          class="av-media"
          onClick={() => {
            if (phase !== 'playing' || controls.play) video.toggle();
          }}
        />
        {state.waiting ? <div class="av-spin" role="status" aria-label={s.loading} /> : null}
        {state.caption === null ? null : (
          <div class="av-caption">
            <span>{state.caption}</span>
          </div>
        )}
        <Question video={video} around={around} act={act} covered={over.length > 0} />
        {state.resumed === null ? null : (
          <Resumed video={video} at={state.resumed} around={around} />
        )}
        {panels.map((cta) => (
          <Cta key={cta.id} cta={cta} video={video} around={around} hidden={over.length === 0} />
        ))}
        {video.started && phase !== 'preview' && phase !== 'failed' ? (
          <Controls video={video} around={around} full={full} toggleFull={toggleFull} />
        ) : phase === 'preview' && controls.bar ? (
          <div class="av-controls">
            <Bar video={video} />
          </div>
        ) : null}
      </div>
      {ctas
        .filter((cta) => cta.placement === 'below')
        .map((cta) => (
          <Cta key={cta.id} cta={cta} video={video} around={around} />
        ))}
      {chapters.show === 'below' && chapters.items.length > 0 ? (
        <ol class="av-chapters" aria-label={s.chapters}>
          {chapters.items.map((chapter, i) => {
            const content = (
              <>
                <time>{clock(chapter.start_s)}</time>
                <span>{chapter.title}</span>
              </>
            );
            const current = video.started && i === currentChapter(chapters.items, seconds);
            return (
              <li key={`${String(chapter.start_s)}-${chapter.title}`}>
                {chapters.seek || video.canSeek ? (
                  <button
                    type="button"
                    {...(current ? { 'aria-current': 'true' } : {})}
                    onClick={() => goTo(video, chapter.start_s)}
                  >
                    {content}
                  </button>
                ) : (
                  <div {...(current ? { 'aria-current': 'true' } : {})}>{content}</div>
                )}
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

function goTo(video: VideoController, seconds: number): void {
  video.seek(seconds);
  void video.play();
}

/** What covers the picture while the video is not simply playing. */
function Question({
  video,
  around,
  act,
  covered,
}: {
  video: VideoController;
  around: Surroundings;
  act: (fn: () => void) => (event: Event) => void;
  /** A call to action is over the video: no button under it. */
  covered: boolean;
}) {
  const { phase, byVisitor } = video.state;
  const { texts, exit } = video.config.definition;
  const s = around.strings;
  const play = act(() => void video.play());
  const big = (name: IconName, label: string) => (
    <button type="button" class="av-veil av-clear" aria-label={label} onClick={play}>
      <span class="av-big">
        <Icon name={name} />
      </span>
    </button>
  );
  const card = (content: ComponentChildren) => (
    <div class="av-veil" onClick={play}>
      <div class="av-card">{content}</div>
    </div>
  );
  switch (phase) {
    case 'preview':
      return (
        <button type="button" class="av-veil av-clear" onClick={act(() => video.unmute())}>
          <span class="av-prompt">
            <Icon name="silent" />
            <b>{textOf(texts.unmute_title, s.unmuteTitle)}</b>
            <span>{textOf(texts.unmute_subtitle, s.unmuteSubtitle)}</span>
          </span>
        </button>
      );
    case 'resume': {
      const at = video.resumeAt ?? 0;
      return (
        <div class="av-veil" onClick={play}>
          <div class="av-card" onClick={(event) => event.stopPropagation()}>
            <b>{textOf(texts.resume_title, s.resumeTitle, at)}</b>
            <div class="av-row">
              <button type="button" class="av-main" onClick={play}>
                {textOf(texts.resume_continue, s.resumeContinue, at)}
              </button>
              <button type="button" onClick={act(() => void video.play(0))}>
                {textOf(texts.resume_restart, s.resumeRestart)}
              </button>
            </div>
          </div>
        </div>
      );
    }
    case 'away':
      return card(
        <>
          <b>{textOf(texts.pause_title, s.pauseTitle)}</b>
          <div class="av-row">
            <button type="button" class="av-main" onClick={play}>
              {textOf(texts.pause_continue, s.pauseContinue)}
            </button>
          </div>
        </>,
      );
    case 'paused':
      if (covered) return null;
      if (!exit.enabled || !byVisitor) return big('play', s.play);
      return card(
        <>
          {exit.image_url === '' ? null : <img src={exit.image_url} alt="" />}
          {exit.title === '' ? null : <b>{exit.title}</b>}
          {exit.subtitle === '' ? null : <p>{exit.subtitle}</p>}
          <div class="av-row">
            <button type="button" class="av-main" onClick={play}>
              {textOf(texts.pause_continue, s.pauseContinue)}
            </button>
            {exit.button_url === '' || exit.button_text === '' ? null : (
              <a
                href={exit.button_url}
                {...(exit.new_tab ? { target: '_blank', rel: 'noopener' } : { target: '_top' })}
                onClick={(event) => event.stopPropagation()}
              >
                {exit.button_text}
              </a>
            )}
          </div>
        </>,
      );
    case 'ended':
      return covered ? null : big('replay', s.replay);
    case 'idle':
      return big('play', s.play);
    case 'failed':
    case 'unsupported':
      return (
        <div
          class="av-veil"
          style={{ background: 'rgba(6,7,12,.72)', cursor: 'default' }}
          role="alert"
        >
          <div class="av-message">
            <p>{phase === 'failed' ? s.failed : s.unsupported}</p>
            {phase === 'failed' ? (
              <div class="av-row">
                <button type="button" class="av-main" onClick={act(() => void video.retry())}>
                  {s.retry}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      );
    case 'playing':
      return null;
  }
}

/** The video started again on its own from where the visitor was. */
function Resumed({
  video,
  at,
  around,
}: {
  video: VideoController;
  at: number;
  around: Surroundings;
}) {
  const s = around.strings;
  useEffect(() => {
    const timer = setTimeout(() => video.dismissResumed(), NOTICE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div class="av-note" role="status">
      {textOf('', s.resumed, at)}
      <button
        type="button"
        onClick={() => {
          video.dismissResumed();
          video.seek(0);
        }}
      >
        {textOf(video.config.definition.texts.resume_restart, s.resumeRestart)}
      </button>
    </div>
  );
}

function Controls({
  video,
  around,
  full,
  toggleFull,
}: {
  video: VideoController;
  around: Surroundings;
  full: boolean;
  toggleFull: () => void;
}) {
  const { controls, chapters } = video.config.definition;
  const { state, config } = video;
  const s = around.strings;
  const playing = state.phase === 'playing';
  const silent = state.muted || state.volume === 0;
  const button = (name: IconName, label: string, onClick: () => void) => (
    <button type="button" aria-label={label} title={label} onClick={onClick}>
      <Icon name={name} />
    </button>
  );
  const levels = state.levels
    .map((side, index) => ({ side, index }))
    .filter(({ side }) => side > 0)
    .sort((a, b) => b.side - a.side);
  const now = state.levels[state.level];
  return (
    <div class="av-controls">
      <div class="av-tools">
        {controls.play
          ? button(
              playing ? 'pause' : state.phase === 'ended' ? 'replay' : 'play',
              playing ? s.pause : state.phase === 'ended' ? s.replay : s.play,
              () => video.toggle(),
            )
          : null}
        {controls.rewind ? button('rewind', s.rewind, () => video.seek(state.seconds - 10)) : null}
        {controls.volume ? (
          <>
            {button(silent ? 'silent' : 'sound', silent ? s.unmute : s.mute, () =>
              video.setMuted(!silent),
            )}
            <input
              class="av-volume"
              type="range"
              min="0"
              max="1"
              step="0.05"
              aria-label={s.volume}
              value={state.muted ? 0 : state.volume}
              onInput={(event) => video.setVolume(Number(event.currentTarget.value))}
            />
          </>
        ) : null}
        {controls.time ? (
          <span class="av-time">
            {clock(state.seconds)} / {clock(config.duration_s)}
          </span>
        ) : null}
        <span class="av-gap" />
        {chapters.show === 'menu' &&
        chapters.items.length > 0 &&
        (chapters.seek || video.canSeek) ? (
          <Pick
            label={s.chapters}
            value={String(currentChapter(chapters.items, state.seconds))}
            options={chapters.items.map(({ title, start_s }, i) => [
              String(i),
              `${clock(start_s)}  ${title}`,
            ])}
            onPick={(value) => goTo(video, chapters.items[Number(value)]?.start_s ?? 0)}
          >
            <Icon name="chapters" />
          </Pick>
        ) : null}
        {controls.captions && config.captions.length > 0 ? (
          <Pick
            label={s.captions}
            value={video.captionLocale ?? ''}
            options={[
              ['', s.off],
              ...config.captions.map(({ locale, label }): Option => [locale, label]),
            ]}
            onPick={(value) => void video.setCaptions(value === '' ? null : value)}
          >
            <Icon name="captions" />
          </Pick>
        ) : null}
        {controls.speed ? (
          <Pick
            label={s.speed}
            value={String(state.rate)}
            options={RATES.map((rate) => [String(rate), `${String(rate)}x`])}
            onPick={(value) => video.setRate(Number(value))}
          >
            {`${String(state.rate)}x`}
          </Pick>
        ) : null}
        {controls.quality && levels.length > 1 ? (
          <Pick
            label={s.quality}
            value={String(state.chosen)}
            options={[
              ['-1', now === undefined ? s.auto : `${s.auto} (${String(now)}p)`],
              ...levels.map(({ side, index }): Option => [String(index), `${String(side)}p`]),
            ]}
            onPick={(value) => video.setLevel(Number(value))}
          >
            {now === undefined ? s.auto : `${String(now)}p`}
          </Pick>
        ) : null}
        {controls.fullscreen
          ? button(full ? 'small' : 'full', full ? s.exitFullscreen : s.fullscreen, toggleFull)
          : null}
      </div>
      {controls.bar ? <Bar video={video} seekLabel={video.canSeek ? s.progress : null} /> : null}
    </div>
  );
}

/** Ahead of the real time as the settings say; the real one where the visitor can move along it. */
function Bar({ video, seekLabel = null }: { video: VideoController; seekLabel?: string | null }) {
  const { duration_s } = video.config;
  const share = video.state.seconds / duration_s;
  if (seekLabel === null) {
    const width = barShare(share, video.config.definition.controls.bar_curve) * 100;
    return (
      <div class="av-bar" aria-hidden="true">
        <i style={{ width: `${width.toFixed(2)}%` }} />
      </div>
    );
  }
  return (
    <input
      class="av-seek"
      type="range"
      min="0"
      max={String(Math.floor(duration_s))}
      step="1"
      aria-label={seekLabel}
      aria-valuetext={clock(video.state.seconds)}
      value={String(Math.floor(video.state.seconds))}
      style={{ '--at': `${(share * 100).toFixed(2)}%` }}
      onInput={(event) => video.seek(Number(event.currentTarget.value))}
    />
  );
}

type Option = [value: string, label: string];

/** A menu of the controls: the one of the device, under the icon. */
function Pick({
  label,
  value,
  options,
  onPick,
  children,
}: {
  label: string;
  value: string;
  options: Option[];
  onPick: (value: string) => void;
  children: ComponentChildren;
}) {
  return (
    <label class="av-pick" title={label}>
      {children}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onPick(event.currentTarget.value)}
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function useAwake(): [boolean, () => void] {
  const [awake, setAwake] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    awake,
    () => {
      setAwake(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setAwake(false), QUIET_MS);
    },
  ];
}

/**
 * Full screen with the video and its calls to action, also the ones that come
 * from the page (the whole element goes). iPhones only give it to the bare
 * video: there the player covers the window instead.
 */
function useFullscreen(host: HTMLElement): [boolean, () => void] {
  const [full, setFull] = useState(false);
  const covers = useRef(false);
  const show = (on: boolean, cover = false) => {
    host.toggleAttribute('data-av-full', on);
    host.toggleAttribute('data-av-theatre', on && cover);
    if (cover || covers.current) document.documentElement.style.overflow = on ? 'hidden' : '';
    covers.current = on && cover;
    setFull(on);
  };
  const isFull = () => (host.getRootNode() as Document | ShadowRoot).fullscreenElement === host;
  useEffect(() => {
    const onChange = () => show(isFull());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && covers.current) show(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('keydown', onKey);
      if (covers.current) show(false);
    };
  }, [host]);
  return [
    full,
    () => {
      if (covers.current) show(false);
      else if (isFull()) void document.exitFullscreen();
      else if (typeof host.requestFullscreen === 'function') {
        host.requestFullscreen().catch(() => show(true, true));
      } else show(true, true);
    },
  ];
}
