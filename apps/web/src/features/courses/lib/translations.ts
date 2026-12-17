import type { CourseTranslation, PutCourseTranslationInput, RichText } from '@amable/api-types';
import { LOCALE_NAMES, LOCALES, type Locale } from '@amable/i18n/client';

/**
 * Language variants of the texts of an event, course, module or lesson. The
 * base texts are written in the course language (events: the workspace
 * language); a translation overrides some of them for one other language and
 * an empty field shows the base text to the students.
 */

export interface TextDraft {
  readonly title: string;
  readonly description: string;
  /** Lessons only: Tiptap document. */
  readonly content: RichText | null;
}

export type TextDrafts = Partial<Record<Locale, TextDraft>>;

export const EMPTY_TEXT: TextDraft = { title: '', description: '', content: null };

/** The languages a translation can be written in: every supported one but the base. */
export function translationLocales(base: Locale): Locale[] {
  return LOCALES.filter((locale) => locale !== base);
}

export function translationDrafts(translations: readonly CourseTranslation[]): TextDrafts {
  const drafts: TextDrafts = {};
  for (const translation of translations)
    drafts[translation.locale] = {
      title: translation.title ?? '',
      description: translation.description ?? '',
      content: translation.content,
    };
  return drafts;
}

export function textOf(drafts: TextDrafts, locale: Locale): TextDraft {
  return drafts[locale] ?? EMPTY_TEXT;
}

/**
 * Languages of the switcher: the other ones, plus the base language itself
 * while a translation is still saved in it (the base language was changed
 * afterwards): students in that language would see it, so it stays reachable
 * to be removed.
 */
export function switcherLocales(base: Locale, saved: TextDrafts): Locale[] {
  const others = translationLocales(base);
  return hasText(saved[base]) ? [...others, base] : others;
}

/** A document with no text and nothing but empty paragraphs. */
export function isEmptyDoc(doc: RichText | null | undefined): boolean {
  if (doc == null) return true;
  return (doc.content ?? []).every((node) => {
    if (typeof node !== 'object' || node === null) return true;
    const { type, content } = node as { type?: unknown; content?: unknown };
    return type === 'paragraph' && (!Array.isArray(content) || content.length === 0);
  });
}

/**
 * Body of `PUT /courseTranslations/…`: blank fields are null (the base text
 * shows); with every field null the server removes the translation.
 */
export function translationInput(draft: TextDraft): PutCourseTranslationInput {
  const title = draft.title.trim();
  const description = draft.description.trim();
  return {
    title: title === '' ? null : title,
    description: description === '' ? null : description,
    ...(isEmptyDoc(draft.content) ? {} : { content: draft.content }),
  };
}

/** True when the draft overrides at least one text. */
export function hasText(draft: TextDraft | undefined): boolean {
  if (draft === undefined) return false;
  const input = translationInput(draft);
  return input.title != null || input.description != null || input.content != null;
}

/**
 * The editor also reports updates that change nothing (e.g. when it becomes
 * editable): a document counts as changed once edited and different from the
 * editor's own reading of the saved one (`baseline`).
 */
export function docChanged(
  doc: RichText | null,
  baseline: string | null | undefined,
  touched: boolean,
): boolean {
  return touched && baseline != null && JSON.stringify(doc) !== baseline;
}

/** Languages whose draft differs from the saved translation (texts, or a changed document). */
export function changedLocales(
  saved: TextDrafts,
  drafts: TextDrafts,
  contentChanged: ReadonlySet<Locale>,
  locales: readonly Locale[],
): Locale[] {
  return locales.filter((locale) => {
    const before = textOf(saved, locale);
    const after = textOf(drafts, locale);
    return (
      before.title !== after.title ||
      before.description !== after.description ||
      contentChanged.has(locale)
    );
  });
}

/** Name of a language in the member's language ("inglese"), capitalized for buttons. */
export function languageName(locale: Locale, formatLocale: string, capitalize = false): string {
  let name: string = LOCALE_NAMES[locale];
  try {
    name = new Intl.DisplayNames([formatLocale], { type: 'language' }).of(locale) ?? name;
  } catch {
    // Unknown display locale: the language's own name.
  }
  return capitalize ? name.charAt(0).toLocaleUpperCase(formatLocale) + name.slice(1) : name;
}
