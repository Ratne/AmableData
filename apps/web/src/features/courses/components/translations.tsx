import {
  COURSE_DESCRIPTION_MAX,
  COURSE_TITLE_MAX,
  type CourseEntityKind,
  type CourseTranslation,
  type PutCourseTranslationInput,
  type RichText,
} from '@amable/api-types';
import type { Locale } from '@amable/i18n/client';
import { DashboardConfirmDialog } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { Languages, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { useCourses, useCoursesMutation } from '../api/hooks';
import type { CoursesClient } from '../api/client';
import {
  changedLocales,
  docChanged,
  EMPTY_TEXT,
  hasText,
  languageName,
  textOf,
  translationDrafts,
  switcherLocales,
  translationInput,
  type TextDraft,
  type TextDrafts,
} from '../lib/translations';
import { FormField } from './common';

/**
 * Language variants of the texts (DC-3bis): a switcher between the base texts
 * and the other supported languages; in a translation the fields edit the
 * override, the placeholders show the base text and an empty field falls back
 * to it.
 */

export interface TranslationDraftsState {
  /** null: the base texts. */
  readonly active: Locale | null;
  readonly setActive: (locale: Locale | null) => void;
  /** Languages a translation can be written in (none while the base is unknown). */
  readonly locales: readonly Locale[];
  readonly text: (locale: Locale) => TextDraft;
  readonly saved: (locale: Locale) => boolean;
  readonly setText: (locale: Locale, patch: Partial<Omit<TextDraft, 'content'>>) => void;
  readonly setContent: (locale: Locale, doc: RichText | null) => void;
  readonly contentReady: (locale: Locale, json: string) => void;
  /** Bumped when a translation is removed, so the content editor starts again empty. */
  readonly editorKey: number;
  readonly changed: readonly Locale[];
  readonly dirty: boolean;
  /** Request bodies of the changed languages (an untouched document is sent as saved). */
  readonly bodies: () => Array<[Locale, PutCourseTranslationInput]>;
  /** The translation was removed on the server. */
  readonly forget: (locale: Locale) => void;
}

export function useTranslationDrafts(
  translations: readonly CourseTranslation[] | undefined,
  base: Locale | null,
  /** Language shown, kept by a parent that outlives the form (it starts again after a save). */
  shown?: readonly [Locale | null, (locale: Locale | null) => void],
): TranslationDraftsState {
  const [saved, setSaved] = useState<TextDrafts>(() => translationDrafts(translations ?? []));
  const [drafts, setDrafts] = useState<TextDrafts>(saved);
  const own = useState<Locale | null>(null);
  const [active, setActive] = shown ?? own;
  const [baselines, setBaselines] = useState<Partial<Record<Locale, string>>>({});
  const [touched, setTouched] = useState<ReadonlySet<Locale>>(new Set());
  const [editorKey, setEditorKey] = useState(0);
  const locales = base === null ? [] : switcherLocales(base, saved);
  const contentChanged = new Set(
    locales.filter((locale) =>
      docChanged(textOf(drafts, locale).content, baselines[locale], touched.has(locale)),
    ),
  );
  const changed = changedLocales(saved, drafts, contentChanged, locales);
  const update = (locale: Locale, patch: Partial<TextDraft>) =>
    setDrafts((all) => ({ ...all, [locale]: { ...textOf(all, locale), ...patch } }));

  return {
    active: active !== null && locales.includes(active) ? active : null,
    setActive,
    locales,
    text: (locale) => textOf(drafts, locale),
    saved: (locale) => hasText(saved[locale]),
    setText: update,
    setContent: (locale, doc) => {
      update(locale, { content: doc });
      setTouched((all) => new Set(all).add(locale));
    },
    contentReady: (locale, json) =>
      setBaselines((all) => (locale in all ? all : { ...all, [locale]: json })),
    editorKey,
    changed,
    dirty: changed.length > 0,
    bodies: () =>
      changed.map((locale) => {
        const draft = textOf(drafts, locale);
        const content = contentChanged.has(locale) ? draft.content : textOf(saved, locale).content;
        return [locale, translationInput({ ...draft, content })];
      }),
    forget: (locale) => {
      const clear = (all: TextDrafts) => ({ ...all, [locale]: EMPTY_TEXT });
      setSaved(clear);
      setDrafts(clear);
      setTouched((all) => {
        const next = new Set(all);
        next.delete(locale);
        return next;
      });
      setBaselines((all) => {
        const { [locale]: _gone, ...rest } = all;
        return rest;
      });
      setEditorKey((value) => value + 1);
    },
  };
}

/** Sends the changed translations, one language after the other. */
export async function saveTranslations(
  api: CoursesClient,
  kind: CourseEntityKind,
  entityId: string,
  state: TranslationDraftsState,
): Promise<void> {
  for (const [locale, body] of state.bodies())
    await api.translations.put(kind, entityId, locale, body);
}

/** "Testo base (italiano)" and the other languages, with "Rimuovi traduzione" for a saved one. */
export function LocaleSwitcher({
  state,
  base,
  kind,
  entityId,
  writable,
}: {
  state: TranslationDraftsState;
  base: Locale | null;
  kind: CourseEntityKind;
  entityId: string;
  writable: boolean;
}) {
  const { t, locale: uiLocale } = useI18n();
  const { api } = useCourses();
  const [removing, setRemoving] = useState<Locale | null>(null);
  const remove = useCoursesMutation({
    mutationFn: (locale: Locale) => api.translations.remove(kind, entityId, locale),
    success: t('courses.translation.removed'),
    onSuccess: (_result, locale) => state.forget(locale),
  });
  if (base === null || state.locales.length === 0) return null;
  const active = state.active;
  const name = (locale: Locale) => languageName(locale, uiLocale);
  return (
    <div className="grid min-w-0 gap-2">
      <LocaleButtons
        base={base}
        locales={state.locales}
        active={active}
        onSelect={state.setActive}
        translated={(locale) => hasText(state.text(locale))}
      />
      {active !== null ? (
        <LocaleHint base={base} active={active}>
          {writable && state.saved(active) ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 cursor-pointer text-destructive"
              disabled={remove.isPending}
              onClick={() => setRemoving(active)}
            >
              {t('courses.translation.remove')}
            </Button>
          ) : null}
        </LocaleHint>
      ) : null}
      <DashboardConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => (next ? undefined : setRemoving(null))}
        title={t('courses.translation.removeTitle', { language: name(removing ?? base) })}
        description={t('courses.translation.removeBody')}
        confirmLabel={t('courses.translation.remove')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          if (removing !== null) remove.mutate(removing);
          setRemoving(null);
        }}
      />
    </div>
  );
}

/**
 * "Testo base (italiano)" and the languages of the translations; a dot marks
 * the translated ones, a warning a translation in the base language. With the
 * base language unknown the first button is just "Testo base".
 */
export function LocaleButtons({
  base,
  locales,
  active,
  onSelect,
  translated,
}: {
  base: Locale | null;
  locales: readonly Locale[];
  active: Locale | null;
  onSelect: (locale: Locale | null) => void;
  translated: (locale: Locale) => boolean;
}) {
  const { t, locale: uiLocale } = useI18n();
  return (
    <div
      role="group"
      aria-label={t('courses.translation.language')}
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      <Languages className="mr-1 size-4 text-muted-foreground" aria-hidden />
      <Button
        type="button"
        size="sm"
        variant={active === null ? 'secondary' : 'ghost'}
        aria-pressed={active === null}
        className="cursor-pointer"
        onClick={() => onSelect(null)}
      >
        {base === null
          ? t('courses.translation.baseUnknown')
          : t('courses.translation.base', { language: languageName(base, uiLocale) })}
      </Button>
      {locales.map((locale) => (
        <Button
          key={locale}
          type="button"
          size="sm"
          variant={active === locale ? 'secondary' : 'ghost'}
          aria-pressed={active === locale}
          className="cursor-pointer"
          onClick={() => onSelect(locale)}
        >
          {locale === base ? (
            <TriangleAlert className="size-3.5 text-amber-600" aria-hidden />
          ) : null}
          {languageName(locale, uiLocale, true)}
          {translated(locale) ? (
            <span
              className="size-1.5 rounded-full bg-emerald-500"
              title={t('courses.translation.present')}
              aria-label={t('courses.translation.present')}
              role="img"
            />
          ) : null}
        </Button>
      ))}
    </div>
  );
}

/** What editing a translation means (or that it is in the base language), with an action. */
export function LocaleHint({
  base,
  active,
  children,
}: {
  base: Locale | null;
  active: Locale;
  children?: ReactNode;
}) {
  const { t, locale: uiLocale } = useI18n();
  const name = languageName(active, uiLocale);
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      <span className="min-w-0">
        {active === base
          ? t('courses.translation.baseClash', { language: name })
          : t('courses.translation.hint', { language: name })}
      </span>
      {children}
    </div>
  );
}

/**
 * Title and description of the base texts, or of the active translation
 * (placeholders with the base text, both optional).
 */
export function TextFields({
  state,
  title,
  description,
  onTitle,
  onDescription,
  rows = 3,
  autoFocus = false,
}: {
  state: TranslationDraftsState;
  title: string;
  description: string;
  onTitle: (value: string) => void;
  onDescription: (value: string) => void;
  rows?: number;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const locale = state.active;
  const text = locale === null ? null : state.text(locale);
  return (
    <>
      <FormField label={t('courses.field.title')}>
        {(id) => (
          <Input
            id={id}
            autoFocus={autoFocus}
            value={text === null ? title : text.title}
            placeholder={text === null ? undefined : title}
            maxLength={COURSE_TITLE_MAX}
            onChange={(e) =>
              locale === null
                ? onTitle(e.target.value)
                : state.setText(locale, { title: e.target.value })
            }
          />
        )}
      </FormField>
      <FormField label={t('courses.field.description')} hint={t('courses.field.descriptionHint')}>
        {(id) => (
          <Textarea
            id={id}
            rows={rows}
            value={text === null ? description : text.description}
            placeholder={text === null ? undefined : description}
            maxLength={COURSE_DESCRIPTION_MAX}
            onChange={(e) =>
              locale === null
                ? onDescription(e.target.value)
                : state.setText(locale, { description: e.target.value })
            }
          />
        )}
      </FormField>
    </>
  );
}
