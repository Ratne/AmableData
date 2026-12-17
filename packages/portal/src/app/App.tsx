import { interpolate } from '@amable/i18n/locale';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { PORTAL_STRINGS } from '../strings';
import type { PortalConfig, PortalMe } from '../types';
import type { ApiFailure, PortalApi } from './api';
import { Catalog } from './Catalog';
import { Course } from './Course';
import { themeColors } from './format';
import { Lesson } from './Lesson';
import { portalTexts, uiLocale } from './locale';
import { Profile } from './Profile';
import { needsSession, parseRoute, routePath, type PortalRoute } from './router';
import { AppContext, Failure, Link, Skeleton, type PortalApp } from './shared';
import { LinkContinue, SignIn, type SignInNotice } from './SignIn';
import { takeLinkToken } from './token';

type Boot =
  | { readonly state: 'loading' }
  | { readonly state: 'ready' }
  | { readonly state: 'failed'; readonly failure: ApiFailure };

/**
 * The portal app: history routing under `config.base`, the signed-in student
 * (`GET /me`), the page language and the shell (header, navigation, main).
 * A magic link token (already out of the address bar) waits in memory for
 * the student to press Continue; with a session already on the device the
 * page says whose it is and also offers to keep it (the link stays unused).
 */
export function App({
  config,
  api,
  linkToken,
}: {
  config: PortalConfig;
  api: PortalApi;
  linkToken: string | null;
}) {
  const [route, setRoute] = useState<PortalRoute>(() => parseRoute(location.pathname, config.base));
  const [me, setMe] = useState<PortalMe | null>(null);
  const [boot, setBoot] = useState<Boot>({ state: 'loading' });
  const [notice, setNotice] = useState<SignInNotice | null>(null);
  const [logoFailed, setLogoFailed] = useState(false);
  const [consuming, setConsuming] = useState(false);
  /** A magic link opened in the browser, used only by the Continue button. */
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  /** Why the last Continue failed while the link may still be valid. */
  const [linkFailure, setLinkFailure] = useState<ApiFailure | null>(null);
  const routeRef = useRef(route);
  routeRef.current = route;
  /** Path of the page shown: a history entry of the same page (an in-page anchor) is no navigation. */
  const shownPath = useRef(location.pathname);
  const main = useRef<HTMLElement>(null);
  /** Set by navigations after the first page: the focus moves to the new page. */
  const booted = useRef(false);
  const moveFocus = useRef(false);
  const locale = uiLocale(config, me);
  const texts = portalTexts(config, locale);
  const strings = PORTAL_STRINGS[locale];
  const theme = useMemo(() => themeColors(config.color), [config.color]);

  const go = (next: PortalRoute, replace = false) => {
    const path = routePath(next, config.base);
    if (replace) history.replaceState(null, '', path);
    else history.pushState(null, '', path);
    routeRef.current = next;
    shownPath.current = path;
    moveFocus.current = booted.current;
    setRoute(next);
  };

  /** Loads the student; on the sign-in page a session moves on to the catalog. */
  const loadMe = async (): Promise<void> => {
    const answer = await api.me();
    if (answer.ok) {
      setMe(answer.value);
      setNotice(null);
      if (routeRef.current.name === 'signIn') go({ name: 'catalog' }, true);
      setBoot({ state: 'ready' });
      return;
    }
    setMe(null);
    const signInPage = routeRef.current.name === 'signIn';
    if (answer.failure.status === 401 || signInPage) {
      if (!signInPage && needsSession(routeRef.current)) go({ name: 'signIn' }, true);
      setBoot({ state: 'ready' });
      return;
    }
    setBoot({ state: 'failed', failure: answer.failure });
  };

  /**
   * A magic link in the address: the sign-in page asks to continue with it.
   * The session check only tells whether another session is already on the
   * device (the link may be for another account): the page then names it.
   */
  const openLink = async (token: string): Promise<void> => {
    setBoot({ state: 'loading' });
    const answer = await api.me();
    setNotice(null);
    setLinkFailure(null);
    setMe(answer.ok ? answer.value : null);
    setPendingLink(token);
    if (routeRef.current.name !== 'signIn') go({ name: 'signIn' }, true);
    setBoot({ state: 'ready' });
  };

  /** The signed-in student keeps the current session: the link stays unused. */
  const stayWithSession = (): void => {
    setPendingLink(null);
    setLinkFailure(null);
    go({ name: 'catalog' }, true);
  };

  /**
   * A magic link: a new session (the server ends the one in the cookie), then
   * the catalog. A used or expired link says so on the sign-in page (a session
   * still on the device stays, the student is told the link did not work); any
   * other failure keeps the link for another try.
   */
  const signInWithLink = async (token: string): Promise<void> => {
    setLinkFailure(null);
    setConsuming(true);
    setBoot({ state: 'loading' });
    const consumed = await api.consumeLink(token);
    setConsuming(false);
    if (consumed.ok) {
      setPendingLink(null);
      go({ name: 'catalog' }, true);
      await loadMe();
      return;
    }
    if (consumed.failure.status !== 401) {
      setLinkFailure(consumed.failure);
      setBoot({ state: 'ready' });
      return;
    }
    setPendingLink(null);
    const current = await api.me();
    setMe(current.ok ? current.value : null);
    setNotice({ kind: 'linkInvalid' });
    go({ name: 'signIn' }, true);
    setBoot({ state: 'ready' });
  };

  useEffect(() => {
    const onPop = () => {
      if (location.pathname === shownPath.current) return;
      shownPath.current = location.pathname;
      moveFocus.current = true;
      setRoute(parseRoute(location.pathname, config.base));
    };
    // The link pasted into a tab where the portal is already open: no new page load.
    const onHash = () => {
      if (!location.hash.startsWith('#token=')) return;
      const token = takeLinkToken();
      if (token !== null) void openLink(token);
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onHash);
    void (linkToken === null ? loadMe() : openLink(linkToken));
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  // A page that needs a session without one (after sign-out, back button): sign in.
  useEffect(() => {
    if (boot.state === 'ready' && me === null && needsSession(route)) {
      go({ name: 'signIn' }, true);
    }
  }, [boot.state, me, route]);

  useEffect(() => {
    if (boot.state === 'ready') booted.current = true;
  }, [boot.state]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // After a navigation the focus moves to the new page (screen readers, keyboard).
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [route]);

  const app: PortalApp = {
    config,
    api,
    locale,
    texts,
    strings,
    route,
    me,
    go,
    sessionLost() {
      setMe(null);
      setNotice({ kind: 'sessionEnded' });
      setBoot({ state: 'ready' });
      go({ name: 'signIn' }, true);
    },
    async refreshMe() {
      const answer = await api.me();
      if (answer.ok) setMe(answer.value);
      else if (answer.failure.status === 401) app.sessionLost();
      return answer.ok;
    },
    async signedIn() {
      setNotice(null);
      go({ name: 'catalog' }, true);
      setBoot({ state: 'loading' });
      await loadMe();
    },
    async signOut() {
      const answer = await api.signOut();
      if (answer.ok || answer.failure.status === 401) {
        setMe(null);
        setNotice({ kind: 'signedOut' });
        setBoot({ state: 'ready' });
        go({ name: 'signIn' }, true);
      }
      return answer;
    },
  };

  let page;
  if (boot.state === 'loading') {
    page = consuming ? (
      <BusyState text={strings.signingIn} />
    ) : (
      <Skeleton blocks={[{ h: 34, w: '50%' }, { h: 200 }]} />
    );
  } else if (boot.state === 'failed') {
    page = (
      <Failure
        failure={boot.failure}
        onRetry={() => {
          setBoot({ state: 'loading' });
          void loadMe();
        }}
        home
      />
    );
  } else if (route.name === 'signIn') {
    page =
      pendingLink === null ? (
        <SignIn notice={notice} />
      ) : (
        <LinkContinue
          onContinue={() => void signInWithLink(pendingLink)}
          signedInAs={me?.email ?? null}
          onStay={stayWithSession}
          failure={linkFailure}
        />
      );
  } else if (route.name === 'notFound') {
    page = (
      <div class="pt-state">
        <h1>{strings.notFoundTitle}</h1>
        <p class="pt-muted">{strings.notFoundText}</p>
      </div>
    );
  } else if (me === null) {
    page = null;
  } else if (route.name === 'catalog') {
    page = <Catalog />;
  } else if (route.name === 'course') {
    page = <Course key={route.id} id={route.id} />;
  } else if (route.name === 'lesson') {
    page = <Lesson key={route.id} id={route.id} />;
  } else {
    page = <Profile />;
  }

  const brandTarget: PortalRoute = me === null ? { name: 'signIn' } : { name: 'catalog' };
  return (
    <AppContext.Provider value={app}>
      <div
        class="pt"
        style={{
          '--primary': theme.primary,
          '--on-primary': theme.onPrimary,
          '--accent': theme.accent,
        }}
      >
        <a
          class="pt-skip"
          href="#pt-main"
          onClick={(event) => {
            event.preventDefault();
            main.current?.focus();
          }}
        >
          {strings.skipToContent}
        </a>
        <header class="pt-head">
          <div class="pt-head-in">
            <Link to={brandTarget} class="pt-brand">
              {config.logo && !logoFailed ? (
                <img
                  src={`${config.base}/portal/assets/logo`}
                  alt={interpolate(strings.logoAlt, { name: texts.name })}
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <span>{texts.name}</span>
              )}
            </Link>
            {me === null ? null : (
              <nav class="pt-nav" aria-label={texts.name}>
                <Link to={{ name: 'catalog' }} current={route.name === 'catalog'}>
                  {strings.navCourses}
                </Link>
                <Link to={{ name: 'profile' }} current={route.name === 'profile'}>
                  {strings.navProfile}
                </Link>
              </nav>
            )}
          </div>
        </header>
        <main id="pt-main" class="pt-main" ref={main} tabIndex={-1}>
          {page}
        </main>
      </div>
    </AppContext.Provider>
  );
}

function BusyState({ text }: { text: string }) {
  return (
    <div class="pt-state" role="status">
      <span class="pt-spin" aria-hidden="true" /> {text}
    </div>
  );
}
