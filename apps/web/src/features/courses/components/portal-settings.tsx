import {
  PORTAL_TITLE_MAX,
  PORTAL_WELCOME_MAX,
  type PortalSettings,
  type PortalStatus,
} from '@amable/api-types';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@amable/i18n/client';
import { DashboardButton, PageBody, PageToolbar } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { Switch } from '@amable/ui/ui/switch';
import { Textarea } from '@amable/ui/ui/textarea';
import { Link } from '@tanstack/react-router';
import { CircleCheck, CircleDashed, ExternalLink, Info, Save, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { useWorkspaceProfile } from '../../workspace/api';
import {
  useCoursePermissions,
  useCourses,
  useCoursesMutation,
  usePortalCourses,
  usePortalSettings,
  usePortalStatus,
} from '../api/hooks';
import {
  hasLiveCourse,
  hasPortalText,
  isDevAddress,
  portalChecklist,
  portalDraft,
  portalDraftErrors,
  portalInput,
  portalTextLocales,
  portalTextsOf,
  sameDraft,
  type ChecklistState,
  type PortalDraft,
  type PortalTextDraft,
} from '../lib/portal';
import { languageName } from '../lib/translations';
import { Choice, ErrorNotice, FormField, Pill, SectionCard } from './common';
import { LocaleButtons, LocaleHint } from './translations';
import { UnsavedChangesGuard } from './unsaved-guard';

/**
 * "Portale" tab of the courses home: the student portal settings (on/off,
 * texts, look, sign-in), where the portal is reachable and what is still
 * missing to go live. Editing needs courses:write; the server checks it.
 */
export function PortalTab() {
  const settings = usePortalSettings();
  // The form starts again from the server after its own save, or when the
  // settings change elsewhere while it has no changes.
  const [version, setVersion] = useState(0);
  if (settings.error) {
    return (
      <PageBody className="pt-4">
        <ErrorNotice error={settings.error} />
      </PageBody>
    );
  }
  if (settings.data === undefined) {
    return (
      <PageBody className="grid gap-4 pt-4">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </PageBody>
    );
  }
  return (
    <PortalForm
      key={version}
      saved={settings.data}
      onReload={() => setVersion((value) => value + 1)}
    />
  );
}

function PortalForm({ saved, onReload }: { saved: PortalSettings; onReload: () => void }) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const { writable } = useCoursePermissions();
  const [initial] = useState(saved);
  const [draft, setDraft] = useState(() => portalDraft(initial));
  const set = <K extends keyof PortalDraft>(key: K, value: PortalDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  // Texts per language: the base ones are in the portal language (else the workspace one).
  const workspaceLocale = useWorkspaceLocale(slug);
  const base = draft.default_locale ?? workspaceLocale;
  const textLocales = portalTextLocales(
    base,
    portalDraft(initial).translations,
    draft.translations,
  );
  const [shownLocale, setShownLocale] = useState<Locale | null>(null);
  const active = shownLocale !== null && textLocales.includes(shownLocale) ? shownLocale : null;
  const texts = active === null ? null : portalTextsOf(draft.translations, active);
  const setTexts = (locale: Locale, patch: Partial<PortalTextDraft>) =>
    setDraft((current) => ({
      ...current,
      translations: {
        ...current.translations,
        [locale]: { ...portalTextsOf(current.translations, locale), ...patch },
      },
    }));
  const dirty = !sameDraft(draft, portalDraft(initial));
  const errors = portalDraftErrors(draft);
  const valid = !errors.threshold && !errors.primary_color;

  useEffect(() => {
    if (!dirty && !sameDraft(portalDraft(saved), portalDraft(initial))) onReload();
  }, [dirty, saved, initial, onReload]);

  const save = useCoursesMutation({
    mutationFn: () => api.portal.saveSettings(portalInput(draft, initial)),
    success: t('courses.portal.saved'),
    onSuccess: onReload,
  });

  return (
    <>
      <PageToolbar
        filters={
          <p className="hidden text-sm text-muted-foreground sm:block">
            {t('courses.portal.intro')}
          </p>
        }
        actions={
          writable ? (
            <DashboardButton
              variant="primary"
              disabled={!dirty || !valid || save.isPending}
              onClick={() => save.mutate(undefined)}
            >
              <Save aria-hidden /> {t('common.save')}
            </DashboardButton>
          ) : null
        }
      />
      <UnsavedChangesGuard dirty={dirty} />
      <PageBody className="grid grid-cols-1 gap-4 pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        {/* Locked while saving: the form starts again from the saved settings afterwards. Read only
            without courses:write, except the language of the texts shown. */}
        <fieldset disabled={save.isPending} className="grid min-w-0 content-start gap-4">
          <SectionCard title={t('courses.portal.general')}>
            <div className="grid min-w-0 gap-4">
              <SwitchRow
                label={t('courses.portal.enabled')}
                hint={t('courses.portal.enabledHint')}
                checked={draft.enabled}
                onChange={(value) => set('enabled', value)}
                disabled={!writable}
              />
              <div className="grid min-w-0 gap-2">
                <LocaleButtons
                  base={base}
                  locales={textLocales}
                  active={active}
                  onSelect={setShownLocale}
                  translated={(locale) => hasPortalText(draft.translations[locale])}
                />
                {active !== null ? (
                  <LocaleHint base={base} active={active}>
                    {writable && texts !== null && hasPortalText(texts) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 cursor-pointer text-destructive"
                        onClick={() => setTexts(active, { title: '', welcome: '' })}
                      >
                        {t('courses.translation.remove')}
                      </Button>
                    ) : null}
                  </LocaleHint>
                ) : null}
              </div>
              <FormField label={t('courses.portal.title')} hint={t('courses.portal.titleHint')}>
                {(id) => (
                  <Input
                    id={id}
                    value={texts === null ? draft.title : texts.title}
                    placeholder={texts === null ? undefined : draft.title}
                    maxLength={PORTAL_TITLE_MAX}
                    disabled={!writable}
                    onChange={(event) =>
                      active === null
                        ? set('title', event.target.value)
                        : setTexts(active, { title: event.target.value })
                    }
                  />
                )}
              </FormField>
              <FormField label={t('courses.portal.welcome')} hint={t('courses.portal.welcomeHint')}>
                {(id) => (
                  <Textarea
                    id={id}
                    value={texts === null ? draft.welcome : texts.welcome}
                    placeholder={texts === null ? undefined : draft.welcome}
                    rows={4}
                    maxLength={PORTAL_WELCOME_MAX}
                    disabled={!writable}
                    onChange={(event) =>
                      active === null
                        ? set('welcome', event.target.value)
                        : setTexts(active, { welcome: event.target.value })
                    }
                  />
                )}
              </FormField>
              <LocaleField
                value={draft.default_locale}
                onChange={(value) => set('default_locale', value)}
                disabled={!writable}
              />
            </div>
          </SectionCard>

          <SectionCard title={t('courses.portal.look')}>
            <div className="grid min-w-0 gap-4">
              <FormField
                label={t('courses.portal.color')}
                hint={t('courses.portal.colorHint')}
                error={errors.primary_color ? t('courses.portal.colorInvalid') : null}
              >
                {(id) => (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="color"
                      aria-label={t('courses.portal.color')}
                      className="h-9 w-12 cursor-pointer rounded-md border bg-transparent p-1 disabled:cursor-not-allowed"
                      disabled={!writable}
                      value={
                        draft.primary_color !== '' && !errors.primary_color
                          ? draft.primary_color
                          : '#4f46e5'
                      }
                      onChange={(event) => set('primary_color', event.target.value)}
                    />
                    <Input
                      id={id}
                      className="w-32 font-mono"
                      placeholder="#4f46e5"
                      maxLength={7}
                      disabled={!writable}
                      value={draft.primary_color}
                      aria-invalid={errors.primary_color}
                      onChange={(event) => set('primary_color', event.target.value.trim())}
                    />
                    {draft.primary_color !== '' && writable ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => set('primary_color', '')}
                      >
                        {t('courses.portal.colorReset')}
                      </Button>
                    ) : null}
                  </div>
                )}
              </FormField>
              <SwitchRow
                label={t('courses.portal.logo')}
                hint={t('courses.portal.logoHint')}
                checked={draft.use_workspace_logo}
                onChange={(value) => set('use_workspace_logo', value)}
                disabled={!writable}
              />
            </div>
          </SectionCard>

          <SectionCard title={t('courses.portal.signIn')}>
            <div className="grid min-w-0 gap-4">
              <p className="text-sm text-muted-foreground">{t('courses.portal.signInIntro')}</p>
              <SwitchRow
                label={t('courses.portal.password')}
                hint={t('courses.portal.passwordHint')}
                checked={draft.password_login}
                onChange={(value) => set('password_login', value)}
                disabled={!writable}
              />
              <TurnstileField
                checked={draft.turnstile}
                onChange={(value) => set('turnstile', value)}
                disabled={!writable}
              />
            </div>
          </SectionCard>

          <SectionCard title={t('courses.portal.progress')}>
            <FormField
              label={t('courses.portal.threshold')}
              hint={t('courses.portal.thresholdHint')}
              error={errors.threshold ? t('courses.portal.thresholdInvalid') : null}
            >
              {(id) => (
                <div className="flex items-center gap-2">
                  <Input
                    id={id}
                    className="w-24 tabular-nums"
                    inputMode="numeric"
                    maxLength={3}
                    disabled={!writable}
                    value={draft.threshold}
                    aria-invalid={errors.threshold}
                    onChange={(event) => set('threshold', event.target.value)}
                  />
                  <span className="text-sm text-muted-foreground" aria-hidden>
                    %
                  </span>
                </div>
              )}
            </FormField>
          </SectionCard>
        </fieldset>

        <div className="grid min-w-0 content-start gap-4">
          <DomainCard />
          <ChecklistCard settings={initial} />
        </div>
      </PageBody>
    </>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
  children,
}: {
  label: string;
  hint: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="flex min-w-0 items-start justify-between gap-4">
      <div className="grid min-w-0 gap-0.5">
        <Label htmlFor={id} className={disabled ? undefined : 'cursor-pointer'}>
          {label}
        </Label>
        <div id={hintId} className="grid gap-1.5 text-xs text-muted-foreground">
          {hint}
          {children}
        </div>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-describedby={hintId}
        className="mt-0.5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
      />
    </div>
  );
}

/** The workspace language; null when unknown (readable only with contacts:read). */
function useWorkspaceLocale(slug: string): Locale | null {
  const profile = useWorkspaceProfile(slug);
  return profile.data === undefined ? null : (profile.data.language ?? DEFAULT_LOCALE);
}

function LocaleField({
  value,
  onChange,
  disabled,
}: {
  value: Locale | null;
  onChange: (value: Locale | null) => void;
  disabled: boolean;
}) {
  const { t, formatLocale } = useI18n();
  const { slug } = useCourses();
  const workspace = useWorkspaceLocale(slug);
  return (
    <FormField label={t('courses.portal.locale')} hint={t('courses.portal.localeHint')}>
      {(id) => (
        <Choice
          id={id}
          value={value}
          noneLabel={
            workspace === null
              ? t('courses.portal.localeWorkspaceUnknown')
              : t('courses.portal.localeWorkspace', {
                  language: languageName(workspace, formatLocale),
                })
          }
          options={LOCALES.map((locale) => ({
            value: locale,
            label: languageName(locale, formatLocale, true),
          }))}
          onChange={(next) => onChange(next as Locale | null)}
          disabled={disabled}
        />
      )}
    </FormField>
  );
}

function TurnstileField({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const status = usePortalStatus().data;
  return (
    <SwitchRow
      label={t('courses.portal.turnstile')}
      hint={t('courses.portal.turnstileHint')}
      checked={checked}
      onChange={onChange}
      disabled={disabled}
    >
      <span>{t('courses.portal.turnstileWidget')}</span>
      {status?.domain ? (
        <span>
          {t('courses.portal.turnstileHost')}{' '}
          <code className="rounded bg-muted px-1 py-0.5 break-all">{status.domain.hostname}</code>
        </span>
      ) : null}
      {status !== undefined && !status.turnstile_available ? (
        <span className="flex gap-1.5 text-amber-700 dark:text-amber-300">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('courses.portal.turnstileMissing')}
        </span>
      ) : null}
    </SwitchRow>
  );
}

const DOMAIN_TONE = { verified: 'success', pending: 'warning', failed: 'danger' } as const;

function DomainCard() {
  const { t } = useI18n();
  const { can } = useCoursePermissions();
  const status = usePortalStatus();
  const manage = can('domains:manage');
  return (
    <SectionCard title={t('courses.portal.domain')}>
      {status.error ? (
        <ErrorNotice error={status.error} />
      ) : status.data === undefined ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <DomainState status={status.data} manage={manage} />
      )}
    </SectionCard>
  );
}

function DomainState({ status, manage }: { status: PortalStatus; manage: boolean }) {
  const { t } = useI18n();
  const { slug } = useCourses();
  const domain = status.domain;
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      {domain === null ? (
        <p className="text-muted-foreground">{t('courses.portal.domainNone')}</p>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 font-medium break-all">{domain.hostname}</span>
          <Pill tone={DOMAIN_TONE[domain.status]}>
            {t(`courses.portal.domainStatus.${domain.status}`)}
          </Pill>
        </div>
      )}
      {domain?.status === 'verified' ? null : (
        <p className="text-muted-foreground">
          {domain === null ? null : `${t('courses.portal.domainVerify')} `}
          {manage ? (
            <Link
              to="/t/$tenant/settings/domains"
              params={{ tenant: slug }}
              className="font-medium text-foreground underline underline-offset-2"
            >
              {t('courses.portal.domainsPage')}
            </Link>
          ) : (
            t('courses.portal.domainAskAdmin')
          )}
        </p>
      )}
      {status.url !== null ? (
        <div className="grid gap-1.5">
          <div>
            <Button asChild variant="outline" size="sm">
              <a href={status.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden /> {t('courses.portal.open')}
              </a>
            </Button>
          </div>
          {isDevAddress(status) ? (
            <p className="text-xs text-muted-foreground">{t('courses.portal.devAddress')}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const CHECK_ICON = {
  done: { icon: CircleCheck, className: 'text-emerald-600 dark:text-emerald-400' },
  todo: { icon: CircleDashed, className: 'text-muted-foreground' },
  check: { icon: Info, className: 'text-sky-600 dark:text-sky-400' },
} as const;

function ChecklistCard({ settings }: { settings: PortalSettings }) {
  const { t } = useI18n();
  const status = usePortalStatus();
  const courses = usePortalCourses();
  const error = status.error ?? courses.error;
  if (error) {
    return (
      <SectionCard title={t('courses.portal.checklist')}>
        <ErrorNotice error={error} />
      </SectionCard>
    );
  }
  if (status.data === undefined || courses.data === undefined) {
    return (
      <SectionCard title={t('courses.portal.checklist')}>
        <Skeleton className="h-28 w-full" />
      </SectionCard>
    );
  }
  const list = portalChecklist(settings, status.data, hasLiveCourse(courses.data.data));
  const items: ReadonlyArray<readonly [ChecklistState, string, string]> = [
    [list.enabled, t('courses.portal.check.enabled'), t('courses.portal.check.enabledHint')],
    [list.domain, t('courses.portal.check.domain'), t('courses.portal.check.domainHint')],
    [list.course, t('courses.portal.check.course'), t('courses.portal.check.courseHint')],
    [list.contacts, t('courses.portal.check.contacts'), t('courses.portal.check.contactsHint')],
  ];
  return (
    <SectionCard title={t('courses.portal.checklist')}>
      <ul className="grid gap-3">
        {items.map(([state, label, hint]) => {
          const { icon: Icon, className } = CHECK_ICON[state];
          return (
            <li key={label} className="flex min-w-0 gap-2.5">
              <Icon className={`mt-0.5 size-4 shrink-0 ${className}`} aria-hidden />
              <div className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium">
                  {label}
                  <span className="sr-only"> ({t(`courses.portal.check.state.${state}`)})</span>
                </span>
                <span className="text-xs text-muted-foreground">{hint}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
