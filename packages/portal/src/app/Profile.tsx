import { interpolate } from '@amable/i18n/locale';
import { useState } from 'preact/hooks';
import type { PortalStrings } from '../strings';
import { detailOf, failureKind, type ApiFailure } from './api';
import { localeChoice, localeName } from './locale';
import { Spinner, useApp, usePageTitle } from './shared';

/** A message kept as a key: it is read in the language shown, also after a language change. */
type Message = keyof PortalStrings;
type Status = { readonly tone: 'ok' | 'err'; readonly key: Message } | null;

function generic(failure: ApiFailure): Message {
  const kind = failureKind(failure);
  if (kind === 'network') return 'networkError';
  if (kind === 'rateLimited') return 'rateLimited';
  return 'serverError';
}

/** Profilo: language of the courses, password (set or change), sign out. */
export function Profile() {
  const app = useApp();
  const s = app.strings;
  const me = app.me;
  usePageTitle(s.profileTitle);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<Message | null>(null);
  if (me === null) return null;

  return (
    <div class="pt-narrow">
      <h1>{s.profileTitle}</h1>
      <p class="pt-muted" style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
        {interpolate(s.signedInAs, { email: me.email })}
      </p>
      <LanguageForm />
      {me.password_login ? <PasswordForm /> : null}
      <section class="pt-panel" aria-labelledby="pt-sessions">
        <h2 id="pt-sessions">{s.sessionsHeading}</h2>
        <p class="pt-muted pt-small">{s.sessionsNote}</p>
        {signOutError === null ? null : (
          <p class="pt-alert err" role="alert">
            {s[signOutError]}
          </p>
        )}
        <button
          type="button"
          class="pt-btn"
          disabled={signingOut}
          onClick={() => {
            setSigningOut(true);
            setSignOutError(null);
            void app.signOut().then((answer) => {
              if (answer.ok) return;
              setSigningOut(false);
              setSignOutError(generic(answer.failure));
            });
          }}
        >
          {signingOut ? <Spinner /> : null}
          {signingOut ? s.signingOut : s.signOut}
        </button>
      </section>
    </div>
  );
}

function LanguageForm() {
  const app = useApp();
  const s = app.strings;
  const [value, setValue] = useState(app.me?.account_locale ?? '');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const submit = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    setStatus(null);
    const answer = await app.api.setLocale(localeChoice(value));
    if (!answer.ok) {
      setBusy(false);
      if (answer.failure.status === 401) app.sessionLost();
      else setStatus({ tone: 'err', key: generic(answer.failure) });
      return;
    }
    const refreshed = await app.refreshMe();
    setBusy(false);
    setStatus(
      refreshed ? { tone: 'ok', key: 'languageSaved' } : { tone: 'err', key: 'serverError' },
    );
  };

  return (
    <form class="pt-panel" onSubmit={(event) => void submit(event)} aria-labelledby="pt-lang">
      <h2 id="pt-lang">{s.languageHeading}</h2>
      <label class="pt-field">
        <span>{s.languageLabel}</span>
        <select
          class="pt-select"
          value={value}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            setStatus(null);
          }}
        >
          <option value="">{s.languageAuto}</option>
          {app.config.locales.map((locale) => (
            <option key={locale} value={locale} lang={locale}>
              {localeName(locale)}
            </option>
          ))}
        </select>
      </label>
      {status === null ? null : (
        <p class={`pt-alert ${status.tone}`} role={status.tone === 'err' ? 'alert' : 'status'}>
          {s[status.key]}
        </p>
      )}
      <button type="submit" class="pt-btn primary" disabled={busy}>
        {busy ? <Spinner /> : null}
        {busy ? s.saving : s.save}
      </button>
    </form>
  );
}

type PasswordField = 'current' | 'password' | 'confirm';

function PasswordForm() {
  const app = useApp();
  const s = app.strings;
  const me = app.me;
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [askCurrent, setAskCurrent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [field, setField] = useState<PasswordField | null>(null);
  if (me === null) return null;
  const needsCurrent = me.current_password_required || askCurrent;

  const fail = (key: Message, at: PasswordField | null) => {
    setStatus({ tone: 'err', key });
    setField(at);
  };

  const submit = async (event: Event) => {
    event.preventDefault();
    if (busy) return;
    if (needsCurrent && current === '') return fail('currentRequired', 'current');
    if ([...password].length < 12) return fail('passwordTooShort', 'password');
    if (password !== confirm) return fail('passwordMismatch', 'confirm');
    setBusy(true);
    setStatus(null);
    setField(null);
    const answer = await app.api.setPassword(password, needsCurrent ? current : null);
    if (answer.ok) {
      setCurrent('');
      setPassword('');
      setConfirm('');
      setAskCurrent(false);
      await app.refreshMe();
      setBusy(false);
      setStatus({ tone: 'ok', key: 'passwordSaved' });
      return;
    }
    setBusy(false);
    const failure = answer.failure;
    if (failure.status === 401) return app.sessionLost();
    if (failure.error === 'current_password_required') {
      setAskCurrent(true);
      return fail('currentRequired', 'current');
    }
    if (failure.error === 'invalid_current_password') return fail('wrongCurrent', 'current');
    const reason = failure.status === 422 ? detailOf(failure, 'password') : null;
    if (reason === 'password_too_short') return fail('passwordTooShort', 'password');
    if (reason === 'password_too_long') return fail('passwordTooLong', 'password');
    if (reason === 'password_breached') return fail('passwordBreached', 'password');
    return fail(generic(failure), null);
  };

  const input = (
    name: PasswordField,
    label: string,
    value: string,
    set: (value: string) => void,
    autoComplete: string,
    hint?: string,
  ) => (
    <div class="pt-field">
      <label for={`pt-pw-${name}`}>
        <span>{label}</span>
      </label>
      <input
        id={`pt-pw-${name}`}
        class="pt-input"
        type="password"
        autoComplete={autoComplete}
        value={value}
        maxLength={256}
        aria-invalid={field === name ? 'true' : undefined}
        aria-describedby={
          [
            hint === undefined ? '' : `pt-pw-${name}-hint`,
            field === name ? 'pt-password-status' : '',
          ]
            .filter(Boolean)
            .join(' ') || undefined
        }
        onInput={(event) => set(event.currentTarget.value)}
      />
      {hint === undefined ? null : (
        <p id={`pt-pw-${name}-hint`} class="pt-hint">
          {hint}
        </p>
      )}
    </div>
  );

  return (
    <form
      class="pt-panel"
      onSubmit={(event) => void submit(event)}
      aria-labelledby="pt-password-heading"
      noValidate
    >
      <h2 id="pt-password-heading">{s.passwordHeading}</h2>
      <p class="pt-muted pt-small">
        {me.has_password ? s.passwordIntroChange : s.passwordIntroSet}
      </p>
      {/* Lets password managers tie the new password to the account. */}
      <input
        type="email"
        autoComplete="username"
        value={me.email}
        readOnly
        hidden
        aria-hidden="true"
      />
      {needsCurrent
        ? input('current', s.currentPassword, current, setCurrent, 'current-password')
        : null}
      {input('password', s.newPassword, password, setPassword, 'new-password', s.passwordHint)}
      {input('confirm', s.confirmPassword, confirm, setConfirm, 'new-password')}
      {status === null ? null : (
        <p
          id="pt-password-status"
          class={`pt-alert ${status.tone}`}
          role={status.tone === 'err' ? 'alert' : 'status'}
        >
          {s[status.key]}
        </p>
      )}
      <button type="submit" class="pt-btn primary" disabled={busy}>
        {busy ? <Spinner /> : null}
        {busy ? s.saving : s.savePassword}
      </button>
    </form>
  );
}
