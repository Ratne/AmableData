import { interpolate, type Locale } from '@amable/i18n/locale';
import type { ComponentChildren } from 'preact';
import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { PortalStrings } from '../strings';
import type { PortalConfig, PortalMe, PortalTexts } from '../types';
import { failureKind, type ApiFailure, type ApiResult, type PortalApi } from './api';
import { routePath, type PortalRoute } from './router';

/** What every page gets from the app shell. */
export interface PortalApp {
  readonly config: PortalConfig;
  readonly api: PortalApi;
  readonly locale: Locale;
  /** Portal title and welcome text in `locale`. */
  readonly texts: PortalTexts;
  readonly strings: PortalStrings;
  readonly route: PortalRoute;
  /** Signed-in student (null on the sign-in page). */
  readonly me: PortalMe | null;
  go(route: PortalRoute, replace?: boolean): void;
  /** A call answered 401: back to the sign-in page with a neutral message. */
  sessionLost(): void;
  /** Reloads the student (after a password or language change); false when it failed. */
  refreshMe(): Promise<boolean>;
  signedIn(): Promise<void>;
  signOut(): Promise<ApiResult<{ ok: true }>>;
}

export const AppContext = createContext<PortalApp | null>(null);

export function useApp(): PortalApp {
  const app = useContext(AppContext);
  if (app === null) throw new Error('portal app context missing');
  return app;
}

/** Browser tab title of the page. */
export function usePageTitle(page: string | null): void {
  const { strings, texts } = useApp();
  useEffect(() => {
    document.title =
      page === null ? texts.name : interpolate(strings.pageTitle, { page, name: texts.name });
  }, [page, texts.name, strings]);
}

export type Load<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'ok'; readonly value: T }
  | { readonly state: 'failed'; readonly failure: ApiFailure };

/** Data of a page; a 401 ends the session in the app (sign-in page). */
export function useLoad<T>(
  load: () => Promise<ApiResult<T>>,
  deps: readonly unknown[],
): [Load<T>, () => void] {
  const app = useApp();
  const [result, setResult] = useState<Load<T>>({ state: 'loading' });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setResult({ state: 'loading' });
    void load().then((answer) => {
      if (!live) return;
      if (!answer.ok && answer.failure.status === 401) {
        app.sessionLost();
        return;
      }
      setResult(
        answer.ok
          ? { state: 'ok', value: answer.value }
          : { state: 'failed', failure: answer.failure },
      );
    });
    return () => {
      live = false;
    };
  }, [...deps, round]);
  return [result, () => setRound((n) => n + 1)];
}

/** In-app link: a real `href` (new tab, copy) and history navigation on a plain click. */
export function Link({
  to,
  class: className,
  current,
  children,
}: {
  to: PortalRoute;
  class?: string;
  /** `aria-current="page"` (navigation). */
  current?: boolean;
  children: ComponentChildren;
}) {
  const app = useApp();
  return (
    <a
      href={routePath(to, app.config.base)}
      class={className}
      aria-current={current === true ? 'page' : undefined}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        app.go(to);
      }}
    >
      {children}
    </a>
  );
}

/** Course progress: a bar and the percent of the published lessons completed. */
export function ProgressLine({ percent }: { percent: number }) {
  const { strings } = useApp();
  const value = Math.max(0, Math.min(100, Math.floor(percent)));
  return (
    <span class="pt-progress">
      <span class="pt-bar" aria-hidden="true">
        <span style={{ width: `${String(value)}%` }} />
      </span>
      <span>
        {value === 100
          ? strings.courseCompleted
          : interpolate(strings.courseProgress, { percent: value })}
      </span>
    </span>
  );
}

export function Spinner() {
  return <span class="pt-spin" aria-hidden="true" />;
}

/** Placeholder blocks while a page loads (announced once to screen readers). */
export function Skeleton({ blocks }: { blocks: ReadonlyArray<{ h: number; w?: string }> }) {
  const { strings } = useApp();
  return (
    <div aria-busy="true">
      <p class="pt-sr" role="status">
        {strings.loading}
      </p>
      {blocks.map((block, index) => (
        <div
          key={index}
          class="pt-skel"
          style={{ height: `${String(block.h)}px`, width: block.w ?? '100%', marginBottom: '14px' }}
        />
      ))}
    </div>
  );
}

/** Message of a failed page load, by kind (forbidden, not found, network…), with the way out. */
export function Failure({
  failure,
  onRetry,
  home = false,
}: {
  failure: ApiFailure;
  onRetry: () => void;
  /** The catalog itself failed: offer signing out instead of "back to my courses". */
  home?: boolean;
}) {
  const app = useApp();
  const s = app.strings;
  const kind = failureKind(failure);
  const [busy, setBusy] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState<string | null>(null);
  const back = home ? (
    <button
      type="button"
      class="pt-btn"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        setSignOutFailed(null);
        void app.signOut().then((answer) => {
          setBusy(false);
          if (!answer.ok && answer.failure.status !== 401) {
            setSignOutFailed(
              failureKind(answer.failure) === 'network' ? s.networkError : s.serverError,
            );
          }
        });
      }}
    >
      {busy ? <Spinner /> : null}
      {s.signOut}
    </button>
  ) : (
    <Link to={{ name: 'catalog' }} class="pt-btn">
      {s.backToCourses}
    </Link>
  );
  const [title, text, retry] =
    kind === 'forbidden'
      ? [s.forbiddenTitle, s.forbiddenText, false]
      : kind === 'notFound'
        ? [s.notFoundTitle, s.notFoundText, false]
        : kind === 'unavailable'
          ? [s.unavailableTitle, s.unavailableText, false]
          : kind === 'rateLimited'
            ? [null, s.rateLimited, true]
            : kind === 'network'
              ? [null, s.networkError, true]
              : [null, s.serverError, true];
  return (
    <div class="pt-state" role={retry ? 'alert' : undefined}>
      {title === null ? null : <h1>{title}</h1>}
      <p class="pt-muted">{text}</p>
      {signOutFailed === null ? null : (
        <p class="pt-alert err" role="alert">
          {signOutFailed}
        </p>
      )}
      <div class="pt-actions" style={{ justifyContent: 'center' }}>
        {retry ? (
          <button type="button" class="pt-btn primary" onClick={onRetry}>
            {s.retry}
          </button>
        ) : null}
        {kind === 'unavailable' ? null : back}
      </div>
    </div>
  );
}
