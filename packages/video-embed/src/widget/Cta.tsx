import type { PublicVideoCta, VideoCountdown } from '@amable/api-types';
import { VIDEO_CTA_CLICKABLE, VIDEO_FRAME_SCRIPT } from '@amable/api-types/video-steps';
import { interpolate } from '@amable/i18n/locale';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Place } from './api';
import type { VideoController } from './controller';
import { openDialog } from './dialog';
import { keys } from './store';
import type { Strings } from './strings';
import { clock } from './timeline';

/** What the calls to action need to know about the page around the player. */
export interface Surroundings {
  readonly place: Place;
  readonly host: HTMLElement;
  readonly strings: Strings;
  /** Editor of the workspace: forms and checkouts are only named. */
  readonly preview: boolean;
  /** Our own page: custom HTML never runs with its address. */
  readonly isolated: boolean;
}

/** A form past its time stays this long after it was sent. */
const SENT_MS = 5000;

interface Props {
  cta: PublicVideoCta;
  video: VideoController;
  around: Surroundings;
}

export function Cta({ cta, video, around, hidden = false }: Props & { hidden?: boolean }) {
  const left = useCountdown(cta, video);
  const over = left !== null && left <= 0;
  // Who is paying or writing goes on after the last second, and is not sent away when done.
  const inTime = useRef(false);
  if (over && video.isUsed(cta)) inTime.current = true;
  const expired = over && !video.isUsed(cta);
  const countdown = cta.countdown;
  const gone = expired && countdown?.on_expire !== 'text';
  useEffect(() => {
    if (!gone) video.ctaShown(cta);
  }, [gone]);
  useEffect(() => {
    if (!expired || inTime.current || around.preview || countdown?.on_expire !== 'redirect') return;
    const to = new URL(countdown.url, location.href);
    // A link to this same page would load it again and again.
    if (to.href.split('#')[0] !== location.href.split('#')[0]) location.assign(to.href);
  }, [expired]);
  if (gone) return null;
  return (
    <div
      class={`av-cta av-${cta.placement}`}
      data-cta={cta.id}
      data-type={cta.type}
      hidden={hidden}
    >
      {countdown === null || left === null ? null : (
        <p class="av-count" role="timer">
          {expired ? countdown.expired_text : <Remaining countdown={countdown} left={left} />}
        </p>
      )}
      {expired ? null : <Content cta={cta} video={video} around={around} />}
    </div>
  );
}

function Remaining({ countdown, left }: { countdown: VideoCountdown; left: number }) {
  const [before = '', after = ''] = (
    countdown.text.includes('{time}') ? countdown.text : `${countdown.text} {time}`
  ).split('{time}');
  return (
    <>
      {before}
      <b>{clock(Math.max(0, Math.ceil(left / 1000)))}</b>
      {after}
    </>
  );
}

/** Milliseconds left, updated every second; null without a countdown. */
function useCountdown(cta: PublicVideoCta, video: VideoController): number | null {
  const { countdown } = cta;
  const read = (): number | null => {
    if (countdown === null) return null;
    if (countdown.kind === 'absolute') return Date.parse(countdown.deadline ?? '') - video.now();
    // From the first time this visitor saw it: loading the page again does not start it over.
    const key = keys.countdown(video.config.embed_id, cta.id);
    const length = countdown.minutes * 60_000;
    const known = video.store.number(key);
    const end = known === null || known > Date.now() + length ? Date.now() + length : known;
    if (end !== known) video.store.set(key, String(end));
    return end - Date.now();
  };
  const [left, setLeft] = useState(read);
  useEffect(() => {
    if (countdown === null) return undefined;
    setLeft(read());
    const timer = setInterval(() => setLeft(read()), 1000);
    return () => clearInterval(timer);
  }, [JSON.stringify(countdown)]);
  return left;
}

function Content(props: Props) {
  const { cta } = props;
  if (cta.type === 'button' && cta.button !== null) return <ButtonCta {...props} />;
  if (cta.type === 'html' && cta.html !== null) {
    return props.around.isolated || cta.html.isolated ? (
      <FrameCta {...props} />
    ) : (
      <HtmlCta {...props} />
    );
  }
  if (cta.type === 'form' && cta.form !== null) return <FormCta {...props} />;
  return cta.product === null ? null : <ProductCta {...props} />;
}

function ButtonCta({ cta, video }: Props) {
  const { button } = cta;
  if (button === null) return null;
  return (
    <a
      class={`av-button av-${button.size}`}
      style={{ background: button.color, color: button.text_color }}
      href={button.url}
      {...(button.new_tab ? { target: '_blank', rel: 'noopener' } : { target: '_top' })}
      onClick={() => video.ctaClicked(cta)}
    >
      {button.text}
      {button.subtext === '' ? null : <small>{button.subtext}</small>}
    </a>
  );
}

/** Adds a child to the element of the page, shown in its slot: page styles and other scripts reach it. */
function useSlotted(
  host: HTMLElement,
  name: string,
  fill: (box: HTMLElement) => undefined | (() => void),
) {
  useLayoutEffect(() => {
    const box = document.createElement('div');
    box.slot = name;
    host.appendChild(box);
    const undo = fill(box);
    return () => {
      undo?.();
      box.remove();
    };
  }, [name]);
  return <slot name={name} />;
}

function HtmlCta({ cta, video, around }: Props) {
  return useSlotted(around.host, `cta-${cta.id}`, (box) => {
    // In a slot the text would take the look of the player, not the one of the page.
    const { fontFamily, fontSize, lineHeight, color } = getComputedStyle(around.host);
    Object.assign(box.style, { fontFamily, fontSize, lineHeight, color });
    box.innerHTML = cta.html?.content ?? '';
    // Scripts added as text do not run: each one is made again.
    for (const old of box.querySelectorAll('script')) {
      const script = document.createElement('script');
      for (const { name, value } of old.attributes) script.setAttribute(name, value);
      script.textContent = old.textContent;
      old.replaceWith(script);
    }
    box.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest(VIDEO_CTA_CLICKABLE) !== null) {
        video.ctaClicked(cta);
      }
    });
    return undefined;
  });
}

function FrameCta({ cta, video, around }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      const said = (event.data as { amableVideoCta?: unknown } | null)?.amableVideoCta;
      if (typeof said === 'number' && said > 0) setHeight(Math.min(said, 2000));
      if (said === 'click') video.ctaClicked(cta);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  return (
    <iframe
      ref={frame}
      class="av-frame"
      title={video.config.embed_id}
      // In the editor a link must not take the whole window away from it.
      sandbox={`allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox${around.preview ? '' : ' allow-top-navigation-by-user-activation'}`}
      srcdoc={`<!doctype html><meta charset="utf-8"><style>body{margin:0;display:flow-root;font-family:system-ui,sans-serif}</style>${cta.html?.content ?? ''}<script>${VIDEO_FRAME_SCRIPT}</script>`}
      style={{ height: `${String(height)}px` }}
    />
  );
}

/** Loads another script of the edge once; it finds its own elements, also when added later. */
function loadScript(base: string, file: 'forms.js' | 'checkout.js'): void {
  const src = `${base}/${file}`;
  if ((file === 'forms.js' ? window.amableForms : window.amableCheckout) !== undefined) return;
  if (document.querySelector(`script[src^="${src}"]`) !== null) return;
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  document.head.appendChild(script);
}

function FormCta({ cta, video, around }: Props) {
  if (around.preview) return <p class="av-placeholder">{around.strings.previewForm}</p>;
  return <LiveForm cta={cta} video={video} around={around} />;
}

/** The form widget of the workspace, with its fields, checks, connectors and automations. */
function LiveForm({ cta, video, around }: Props) {
  const { place, host } = around;
  return useSlotted(host, `cta-${cta.id}`, (box) => {
    const viewer = video.store.viewer();
    box.setAttribute('data-amable-form', cta.form?.form_id ?? '');
    box.setAttribute('data-amable-tenant', place.tenant);
    const page = host.getAttribute('data-amable-page');
    if (page !== null) box.setAttribute('data-amable-page', page);
    if (viewer !== null) box.setAttribute('data-amable-video-viewer', viewer);
    box.addEventListener('amable-form:submitted', (event) => {
      const sent = (event as CustomEvent<{ form_id: string; submission_id: string }>).detail;
      // The video goes on: the form does not take the visitor to another page.
      if (cta.form?.resume_on_submit === true) event.preventDefault();
      video.formSent(cta, sent.form_id, sent.submission_id);
      // Time to read the answer of the form.
      setTimeout(() => video.use(cta, false), SENT_MS);
    });
    let written = false;
    box.addEventListener('focusin', () => video.use(cta, true));
    box.addEventListener('input', () => {
      written = true;
      video.use(cta, true);
    });
    // Between two fields nothing has the focus for a moment.
    box.addEventListener('focusout', () =>
      setTimeout(() => {
        const { activeElement } = box.getRootNode() as Document | ShadowRoot;
        if (!written && !box.contains(activeElement)) video.use(cta, false);
      }),
    );
    // What was written stays until it is sent, or the visitor goes back to the video.
    const back = (event: Event) => {
      if (!event.composedPath().includes(box)) video.use(cta, false);
    };
    host.addEventListener('pointerdown', back);
    host.addEventListener('focusin', back);
    loadScript(place.base, 'forms.js');
    return () => {
      host.removeEventListener('pointerdown', back);
      host.removeEventListener('focusin', back);
      video.use(cta, false);
    };
  });
}

function ProductCta({ cta, video, around }: Props) {
  const { product } = cta;
  const close = useRef<(() => void) | null>(null);
  useEffect(() => () => close.current?.(), []);
  if (product === null) return null;
  const open = () => {
    video.ctaClicked(cta);
    const playing = video.state.phase === 'playing';
    video.hold();
    if (document.fullscreenElement !== null) void document.exitFullscreen().catch(() => undefined);
    const box = document.createElement('div');
    if (around.preview) {
      box.textContent = around.strings.previewProduct;
      box.style.cssText = 'text-align:center;padding:40px 0';
    } else {
      box.setAttribute('data-amable-checkout', product.checkout_id);
      box.setAttribute('data-amable-tenant', around.place.tenant);
      loadScript(around.place.base, 'checkout.js');
    }
    close.current = openDialog(box, {
      label: product.text,
      close: around.strings.close,
      width: '620px',
      card: true,
      onClose: () => {
        close.current = null;
        video.use(cta, false);
        if (playing) void video.play();
      },
    });
    video.use(cta, true);
  };
  return (
    <button
      type="button"
      class="av-button av-large"
      style={{ background: product.color, color: product.text_color }}
      onClick={open}
    >
      {product.text}
      {product.subtext === '' ? null : <small>{product.subtext}</small>}
    </button>
  );
}

/** Text of the settings when given, else the built-in one; `{time}` is the second it talks about. */
export const textOf = (own: string, built: string, seconds = 0): string =>
  interpolate(own === '' ? built : own, { time: clock(seconds) });

declare global {
  interface Window {
    amableForms?: unknown;
    amableCheckout?: unknown;
  }
}
