import type { Locale } from '@amable/i18n/locale';
import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * Bot check of the sign-in forms, only when the portal config has a site key.
 * The script comes from the Turnstile origin (allowed by the page CSP) and is
 * loaded on first use: never before the magic link token left the address.
 */

interface TurnstileApi {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      language: string;
      theme: 'light';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  reset(id: string): void;
  remove(id: string): void;
}

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    const failed = (message: string) => {
      // The next mount tries again (a blocked or flaky network must not stick).
      loading = null;
      script.remove();
      reject(new Error(message));
    };
    script.onload = () => {
      const api = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
      if (api === undefined) failed('turnstile missing');
      else resolve(api);
    };
    script.onerror = () => failed('turnstile failed to load');
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * The widget. `onToken` gets each new token (null when it expires). Change
 * `round` after a submit: a token is single use, so the widget starts over.
 */
export function Turnstile({
  sitekey,
  locale,
  label,
  failedText,
  retryText,
  round,
  onToken,
}: {
  sitekey: string;
  locale: Locale;
  label: string;
  /** Shown when the check cannot load (blocked, offline), with a button to try again. */
  failedText: string;
  retryText: string;
  round: number;
  onToken: (token: string | null) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const handler = useRef(onToken);
  handler.current = onToken;

  useEffect(() => {
    let stopped = false;
    setFailed(false);
    loadTurnstile()
      .then((api) => {
        if (stopped || box.current === null) return;
        const id = api.render(box.current, {
          sitekey,
          language: locale,
          theme: 'light',
          callback: (token) => handler.current(token),
          'expired-callback': () => handler.current(null),
          'error-callback': () => handler.current(null),
        });
        widget.current = { api, id };
      })
      .catch(() => {
        handler.current(null);
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
      if (widget.current !== null) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [sitekey, locale, attempt]);

  useEffect(() => {
    if (round === 0 || widget.current === null) return;
    handler.current(null);
    widget.current.api.reset(widget.current.id);
  }, [round]);

  return (
    <div class="pt-turnstile" role="group" aria-label={label}>
      <div ref={box} />
      {failed ? (
        <p class="pt-alert err" role="alert">
          {failedText}{' '}
          <button type="button" class="pt-link" onClick={() => setAttempt((n) => n + 1)}>
            {retryText}
          </button>
        </p>
      ) : null}
    </div>
  );
}
