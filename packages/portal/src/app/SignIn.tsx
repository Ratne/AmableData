import { interpolate } from '@amable/i18n/locale';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PortalStrings } from '../strings';
import { failureKind, type ApiFailure } from './api';
import { Spinner, useApp, usePageTitle } from './shared';
import { Turnstile } from './Turnstile';

/** Message shown above the form: why the student landed here. */
export type SignInNotice =
  | { readonly kind: 'sessionEnded' | 'signedOut' | 'linkInvalid' }
  | { readonly kind: 'failure'; readonly failure: ApiFailure };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Text of a failed sign-in call (link request, password, link consume). */
function failureText(s: PortalStrings, failure: ApiFailure): string {
  if (failure.status === 422) {
    return failure.details.some((detail) => detail.path === 'email')
      ? s.invalidEmail
      : s.invalidCredentials;
  }
  if (failure.error === 'turnstile_required') return s.turnstileRequired;
  if (failure.error === 'password_login_disabled') return s.passwordLoginOff;
  const kind = failureKind(failure);
  if (kind === 'rateLimited') return s.rateLimited;
  if (kind === 'network') return s.networkError;
  if (kind === 'unavailable') return s.unavailableText;
  return s.serverError;
}

/**
 * A magic link opened in the browser. The link is used only when the student
 * presses Continue (or Enter: the button has the focus), never when the page
 * loads, so a mail scanner that opens links and runs their scripts does not
 * spend it. With a session already on the device (`signedInAs`), the page
 * says whose it is: Continue switches to the account of the link, the second
 * button keeps the current one. A failed attempt that leaves the link valid
 * (network, limit, server) shows its error under the button.
 */
export function LinkContinue({
  onContinue,
  signedInAs = null,
  onStay,
  failure = null,
}: {
  onContinue: () => void;
  signedInAs?: string | null;
  onStay?: () => void;
  failure?: ApiFailure | null;
}) {
  const s = useApp().strings;
  const button = useRef<HTMLButtonElement>(null);
  usePageTitle(s.linkContinueTitle);
  useEffect(() => {
    button.current?.focus();
  }, []);
  return (
    <div class="pt-narrow">
      <form
        class="pt-panel"
        onSubmit={(event) => {
          event.preventDefault();
          onContinue();
        }}
      >
        <h1>{s.linkContinueTitle}</h1>
        <p class="pt-muted">
          {signedInAs === null
            ? s.linkContinueText
            : interpolate(s.linkSwitchText, { email: signedInAs })}
        </p>
        <button
          ref={button}
          type="submit"
          class="pt-btn primary block"
          aria-describedby={failure === null ? undefined : 'pt-link-error'}
        >
          {s.linkContinue}
        </button>
        {failure === null ? null : (
          <p id="pt-link-error" class="pt-alert err" role="alert">
            {failureText(s, failure)}
          </p>
        )}
        {signedInAs === null || onStay === undefined ? null : (
          <div class="pt-actions" style={{ justifyContent: 'center' }}>
            <button type="button" class="pt-link" onClick={onStay}>
              {interpolate(s.linkStay, { email: signedInAs })}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}

/**
 * Accesso: the email link (default) or, when the portal allows it, email and
 * password. Every answer about an address is neutral: the link form always
 * says "if this address has access, we sent a link", and a failed password
 * sign-in never says whether the address exists.
 */
export function SignIn({ notice }: { notice: SignInNotice | null }) {
  const app = useApp();
  const s = app.strings;
  const sitekey = app.config.turnstile_sitekey;
  const [mode, setMode] = useState<'link' | 'password'>('link');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; field?: 'email' | 'password' } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  usePageTitle(sent === null ? s.signInTitle : s.linkSentTitle);

  useEffect(() => {
    if (sent !== null) heading.current?.focus();
  }, [sent]);

  const submit = async (event: Event) => {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    if (!EMAIL_RE.test(address)) {
      setError({ text: s.invalidEmail, field: 'email' });
      return;
    }
    if (mode === 'password' && password === '') {
      setError({ text: s.passwordRequired, field: 'password' });
      return;
    }
    if (mode === 'link' && sitekey !== null && token === null) {
      setError({ text: s.turnstileRequired });
      return;
    }
    setBusy(true);
    setError(null);
    // A Turnstile token works once: the widget starts over after this request.
    const check = token;
    setToken(null);
    if (mode === 'link') {
      const answer = await app.api.requestLink(address, check);
      if (answer.ok) setSent(address);
      else setError({ text: failureText(s, answer.failure) });
    } else {
      const answer = await app.api.passwordSignIn(address, password, check);
      if (answer.ok) {
        await app.signedIn();
        return;
      }
      setError(
        answer.failure.status === 401
          ? { text: s.invalidCredentials, field: 'password' }
          : { text: failureText(s, answer.failure) },
      );
    }
    setBusy(false);
    if (sitekey !== null) setRound((n) => n + 1);
  };

  if (sent !== null) {
    return (
      <div class="pt-narrow">
        <div class="pt-panel" role="status">
          <h1 ref={heading} tabIndex={-1}>
            {s.linkSentTitle}
          </h1>
          <p>{interpolate(s.linkSentText, { email: sent })}</p>
          <button
            type="button"
            class="pt-link"
            onClick={() => {
              setSent(null);
              setEmail('');
            }}
          >
            {s.useOtherEmail}
          </button>
        </div>
      </div>
    );
  }

  const noticeText =
    notice === null
      ? null
      : notice.kind === 'failure'
        ? failureText(s, notice.failure)
        : notice.kind === 'sessionEnded'
          ? s.sessionEnded
          : notice.kind === 'signedOut'
            ? s.signedOut
            : s.linkInvalid;
  const noticeTone =
    notice?.kind === 'signedOut' ? 'ok' : notice?.kind === 'sessionEnded' ? 'info' : 'err';

  return (
    <div class="pt-narrow">
      <h1>{s.signInTitle}</h1>
      {app.texts.welcome === null ? null : <p class="pt-pre pt-muted">{app.texts.welcome}</p>}
      {noticeText === null ? null : (
        <p class={`pt-alert ${noticeTone}`} role={noticeTone === 'err' ? 'alert' : 'status'}>
          {noticeText}
        </p>
      )}
      <form class="pt-panel" onSubmit={(event) => void submit(event)} noValidate>
        {mode === 'link' ? <p class="pt-muted">{s.signInIntro}</p> : null}
        <label class="pt-field">
          <span>{s.emailLabel}</span>
          <input
            class="pt-input"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            aria-invalid={error?.field === 'email' ? 'true' : undefined}
            aria-describedby={error === null ? undefined : 'pt-signin-error'}
            onInput={(event) => setEmail(event.currentTarget.value)}
          />
        </label>
        {mode === 'password' ? (
          <label class="pt-field">
            <span>{s.passwordLabel}</span>
            <input
              class="pt-input"
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              aria-invalid={error?.field === 'password' ? 'true' : undefined}
              aria-describedby={error === null ? undefined : 'pt-signin-error'}
              onInput={(event) => setPassword(event.currentTarget.value)}
            />
          </label>
        ) : null}
        {sitekey === null ? null : (
          <Turnstile
            sitekey={sitekey}
            locale={app.locale}
            label={s.turnstileLabel}
            failedText={s.networkError}
            retryText={s.retry}
            round={round}
            onToken={setToken}
          />
        )}
        {error === null ? null : (
          <p id="pt-signin-error" class="pt-alert err" role="alert">
            {error.text}
          </p>
        )}
        <button type="submit" class="pt-btn primary block" disabled={busy}>
          {busy ? <Spinner /> : null}
          {busy
            ? mode === 'link'
              ? s.sending
              : s.signingIn
            : mode === 'link'
              ? s.sendLink
              : s.signIn}
        </button>
        {app.config.password_login ? (
          <div class="pt-actions" style={{ justifyContent: 'center' }}>
            <button
              type="button"
              class="pt-link"
              onClick={() => {
                setMode(mode === 'link' ? 'password' : 'link');
                setError(null);
                setPassword('');
              }}
            >
              {mode === 'link' ? s.withPassword : s.withLink}
            </button>
          </div>
        ) : null}
      </form>
    </div>
  );
}
