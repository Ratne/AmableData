import {
  PORTAL_COLOR_RE,
  type ContactPortalSession,
  type Course,
  type PortalSettings,
  type PortalStatus,
  type UpdatePortalSettingsInput,
} from '@amable/api-types';
import { LOCALES, type Locale } from '@amable/i18n/client';

/**
 * Student portal settings form (Courses > Portale) and the portal panel of a
 * contact: the form draft, its validation, the go-live checklist and the
 * state of a student session.
 */

/** Title and welcome text of one language as typed (`''`: the base text shows). */
export interface PortalTextDraft {
  readonly title: string;
  readonly welcome: string;
}

export type PortalTextDrafts = Partial<Record<Locale, PortalTextDraft>>;

const EMPTY_TEXTS: PortalTextDraft = { title: '', welcome: '' };

export const portalTextsOf = (drafts: PortalTextDrafts, locale: Locale): PortalTextDraft =>
  drafts[locale] ?? EMPTY_TEXTS;

/** The language has a title or a welcome text of its own. */
export const hasPortalText = (texts: PortalTextDraft | undefined): boolean =>
  texts !== undefined && (texts.title.trim() !== '' || texts.welcome.trim() !== '');

/**
 * Languages of the switcher of the texts: every language but the base one
 * (all of them while the base is unknown), plus the base itself while a
 * translation is saved or drafted in it (students in that language see it).
 */
export function portalTextLocales(
  base: Locale | null,
  ...texts: readonly PortalTextDrafts[]
): Locale[] {
  if (base === null) return [...LOCALES];
  const others = LOCALES.filter((locale) => locale !== base);
  return texts.some((drafts) => hasPortalText(drafts[base])) ? [...others, base] : others;
}

export interface PortalDraft {
  readonly enabled: boolean;
  readonly title: string;
  readonly welcome: string;
  readonly translations: PortalTextDrafts;
  /** `''`: no colour of its own (the portal default). */
  readonly primary_color: string;
  readonly use_workspace_logo: boolean;
  readonly default_locale: Locale | null;
  readonly password_login: boolean;
  /** Percentage as typed (50 to 100). */
  readonly threshold: string;
  readonly turnstile: boolean;
}

/** Share of the video (0.5 to 1) shown as a whole percentage. */
const thresholdText = (value: number): string => String(Math.round(value * 100));

export function portalDraft(settings: PortalSettings): PortalDraft {
  return {
    enabled: settings.enabled,
    title: settings.title ?? '',
    welcome: settings.welcome ?? '',
    translations: Object.fromEntries(
      LOCALES.flatMap((locale) => {
        const texts = settings.translations[locale];
        return texts === undefined
          ? []
          : [[locale, { title: texts.title ?? '', welcome: texts.welcome ?? '' }]];
      }),
    ),
    primary_color: settings.primary_color ?? '',
    use_workspace_logo: settings.use_workspace_logo,
    default_locale: settings.default_locale,
    password_login: settings.password_login,
    threshold: thresholdText(settings.completion_threshold),
    turnstile: settings.turnstile,
  };
}

/** A whole percentage from 50 to 100, or null. */
export function parseThreshold(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,3}$/.test(value)) return null;
  const percent = Number(value);
  return percent >= 50 && percent <= 100 ? percent : null;
}

export const colorValid = (text: string): boolean => text === '' || PORTAL_COLOR_RE.test(text);

export interface PortalDraftErrors {
  readonly threshold: boolean;
  readonly primary_color: boolean;
}

export function portalDraftErrors(draft: PortalDraft): PortalDraftErrors {
  return {
    threshold: parseThreshold(draft.threshold) === null,
    primary_color: !colorValid(draft.primary_color.trim()),
  };
}

/** Same texts in every language (a missing language is the same as empty texts). */
function sameTexts(a: PortalTextDrafts, b: PortalTextDrafts): boolean {
  return LOCALES.every((locale) => {
    const x = portalTextsOf(a, locale);
    const y = portalTextsOf(b, locale);
    return x.title === y.title && x.welcome === y.welcome;
  });
}

export function sameDraft(a: PortalDraft, b: PortalDraft): boolean {
  return (Object.keys(a) as Array<keyof PortalDraft>).every((key) =>
    key === 'translations' ? sameTexts(a.translations, b.translations) : a[key] === b[key],
  );
}

/**
 * The PUT body (it replaces every setting). An untouched threshold keeps the
 * saved value, which may have more digits than the percentage shown.
 */
export function portalInput(draft: PortalDraft, saved: PortalSettings): UpdatePortalSettingsInput {
  const text = (value: string) => (value.trim() === '' ? null : value.trim());
  const percent = parseThreshold(draft.threshold);
  const threshold =
    draft.threshold === thresholdText(saved.completion_threshold) || percent === null
      ? saved.completion_threshold
      : percent / 100;
  return {
    enabled: draft.enabled,
    title: text(draft.title),
    welcome: text(draft.welcome),
    // Languages without texts of their own are left out (the base texts show).
    translations: Object.fromEntries(
      LOCALES.flatMap((locale) => {
        const texts = portalTextsOf(draft.translations, locale);
        return hasPortalText(texts)
          ? [[locale, { title: text(texts.title), welcome: text(texts.welcome) }]]
          : [];
      }),
    ),
    primary_color: text(draft.primary_color),
    use_workspace_logo: draft.use_workspace_logo,
    default_locale: draft.default_locale,
    password_login: draft.password_login,
    completion_threshold: threshold,
    turnstile: draft.turnstile,
  };
}

/** A course students can see once they have access: published, with a published lesson. */
export const hasLiveCourse = (courses: readonly Course[]): boolean =>
  courses.some((course) => course.status === 'published' && course.published_lesson_count > 0);

export type ChecklistState = 'done' | 'todo' | 'check';

export interface PortalChecklist {
  readonly enabled: ChecklistState;
  readonly domain: ChecklistState;
  readonly course: ChecklistState;
  /** Never checked here: whether the right contacts have the access tags (preview as a contact tells). */
  readonly contacts: ChecklistState;
}

/** Going live: saved settings on, a verified portal domain, a course with something to see. */
export function portalChecklist(
  settings: PortalSettings,
  status: PortalStatus,
  liveCourse: boolean,
): PortalChecklist {
  return {
    enabled: settings.enabled ? 'done' : 'todo',
    domain: status.domain?.status === 'verified' ? 'done' : 'todo',
    course: liveCourse ? 'done' : 'todo',
    contacts: 'check',
  };
}

/** The portal answers on an address that is not a verified domain: the local dev mirror. */
export const isDevAddress = (status: PortalStatus): boolean =>
  status.url !== null && status.domain?.status !== 'verified';

export type SessionState = 'active' | 'revoked' | 'expired';

export const sessionState = (session: ContactPortalSession): SessionState =>
  session.active ? 'active' : session.revoked_at !== null ? 'revoked' : 'expired';

/** Last time the student used the portal (any session), null when never. */
export function lastAccess(sessions: readonly ContactPortalSession[]): string | null {
  let last: string | null = null;
  let lastMs = -Infinity;
  for (const session of sessions) {
    const ms = Date.parse(session.last_seen_at);
    if (ms > lastMs) {
      lastMs = ms;
      last = session.last_seen_at;
    }
  }
  return last;
}
