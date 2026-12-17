import type { CourseTranslation, RichText } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  changedLocales,
  docChanged,
  EMPTY_TEXT,
  hasText,
  isEmptyDoc,
  languageName,
  textOf,
  translationDrafts,
  translationInput,
  switcherLocales,
  translationLocales,
} from '../../src/features/courses/lib/translations';

const doc = (text: string): RichText => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const emptyDoc: RichText = { type: 'doc', content: [{ type: 'paragraph' }] };

const translation = (
  locale: CourseTranslation['locale'],
  fields: Partial<CourseTranslation>,
): CourseTranslation => ({
  entity_kind: 'lesson',
  entity_id: '01HXLESSON0000000000000000',
  locale,
  title: null,
  description: null,
  content: null,
  updated_at: '2026-12-16T10:00:00.000Z',
  ...fields,
});

describe('translation drafts', () => {
  it('offers every supported language but the base', () => {
    expect(translationLocales('it')).toEqual(['en', 'es']);
    expect(translationLocales('en')).toEqual(['it', 'es']);
  });

  it('keeps a translation saved in the base language reachable (the base language changed)', () => {
    const saved = translationDrafts([translation('it', { title: 'Ciao' })]);
    expect(switcherLocales('it', saved)).toEqual(['en', 'es', 'it']);
    expect(switcherLocales('en', saved)).toEqual(['it', 'es']);
    expect(switcherLocales('it', { it: EMPTY_TEXT })).toEqual(['en', 'es']);
  });

  it('reads saved translations, null fields as empty, missing languages as empty', () => {
    const drafts = translationDrafts([
      translation('en', { title: 'Hello', content: doc('Hi') }),
      translation('es', { description: 'Hola' }),
    ]);
    expect(textOf(drafts, 'en')).toEqual({ title: 'Hello', description: '', content: doc('Hi') });
    expect(textOf(drafts, 'es')).toEqual({ title: '', description: 'Hola', content: null });
    expect(textOf(drafts, 'it')).toBe(EMPTY_TEXT);
  });

  it('treats a document with only empty paragraphs as no content', () => {
    expect(isEmptyDoc(null)).toBe(true);
    expect(isEmptyDoc({ type: 'doc' })).toBe(true);
    expect(isEmptyDoc(emptyDoc)).toBe(true);
    expect(isEmptyDoc({ type: 'doc', content: [{ type: 'paragraph', content: [] }] })).toBe(true);
    expect(isEmptyDoc(doc('x'))).toBe(false);
    expect(isEmptyDoc({ type: 'doc', content: [{ type: 'horizontalRule' }] })).toBe(false);
  });

  it('sends blank fields as null so the base text shows, and drops an empty document', () => {
    expect(translationInput({ title: '  Hello ', description: '   ', content: emptyDoc })).toEqual({
      title: 'Hello',
      description: null,
    });
    expect(translationInput({ title: '', description: 'Text', content: doc('x') })).toEqual({
      title: null,
      description: 'Text',
      content: doc('x'),
    });
    expect(translationInput(EMPTY_TEXT)).toEqual({ title: null, description: null });
  });

  it('knows when a draft overrides something', () => {
    expect(hasText(undefined)).toBe(false);
    expect(hasText(EMPTY_TEXT)).toBe(false);
    expect(hasText({ title: ' ', description: '', content: emptyDoc })).toBe(false);
    expect(hasText({ title: 'T', description: '', content: null })).toBe(true);
    expect(hasText({ title: '', description: '', content: doc('x') })).toBe(true);
  });

  it('counts a document as changed only once edited and different from the editor reading', () => {
    const baseline = JSON.stringify(doc('a'));
    expect(docChanged(doc('b'), baseline, false)).toBe(false);
    expect(docChanged(doc('b'), undefined, true)).toBe(false);
    expect(docChanged(doc('a'), baseline, true)).toBe(false);
    expect(docChanged(doc('b'), baseline, true)).toBe(true);
  });

  it('lists the languages whose draft differs from the saved translation', () => {
    const saved = translationDrafts([translation('en', { title: 'Hello' })]);
    const drafts = {
      ...saved,
      es: { title: 'Hola', description: '', content: null },
    };
    expect(changedLocales(saved, saved, new Set(), ['en', 'es'])).toEqual([]);
    expect(changedLocales(saved, drafts, new Set(), ['en', 'es'])).toEqual(['es']);
    expect(changedLocales(saved, saved, new Set(['en'] as const), ['en', 'es'])).toEqual(['en']);
    const cleared = { ...saved, en: EMPTY_TEXT };
    expect(changedLocales(saved, cleared, new Set(), ['en', 'es'])).toEqual(['en']);
  });

  it('names languages in the member language, capitalized for buttons', () => {
    expect(languageName('en', 'it')).toBe('inglese');
    expect(languageName('es', 'it', true)).toBe('Spagnolo');
    expect(languageName('it', 'en')).toBe('Italian');
  });
});
