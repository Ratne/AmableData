import type { ContactPortalSession, Course, PortalSettings, PortalStatus } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  colorValid,
  hasLiveCourse,
  isDevAddress,
  lastAccess,
  parseThreshold,
  portalChecklist,
  portalDraft,
  portalDraftErrors,
  portalInput,
  portalTextLocales,
  sameDraft,
  sessionState,
} from '../../src/features/courses/lib/portal';

const saved: PortalSettings = {
  enabled: true,
  title: 'Accademia',
  welcome: null,
  translations: { en: { title: 'Academy', welcome: null } },
  primary_color: '#1e6b52',
  use_workspace_logo: true,
  default_locale: null,
  password_login: true,
  completion_threshold: 0.875,
  turnstile: false,
};

describe('portal settings draft', () => {
  it('reads the saved settings as form text and back without changes', () => {
    const draft = portalDraft(saved);
    expect(draft).toEqual({
      enabled: true,
      title: 'Accademia',
      welcome: '',
      translations: { en: { title: 'Academy', welcome: '' } },
      primary_color: '#1e6b52',
      use_workspace_logo: true,
      default_locale: null,
      password_login: true,
      threshold: '88',
      turnstile: false,
    });
    expect(sameDraft(draft, portalDraft(saved))).toBe(true);
    // An untouched threshold keeps the saved value with all its digits.
    expect(portalInput(draft, saved)).toEqual({
      enabled: true,
      title: 'Accademia',
      welcome: null,
      translations: { en: { title: 'Academy', welcome: null } },
      primary_color: '#1e6b52',
      use_workspace_logo: true,
      default_locale: null,
      password_login: true,
      completion_threshold: 0.875,
      turnstile: false,
    });
  });

  it('sends every field (the PUT replaces them): trimmed texts, blanks as null, the typed percentage', () => {
    const draft = {
      ...portalDraft(saved),
      title: '  ',
      welcome: '  Benvenuti\n',
      primary_color: '',
      default_locale: 'it' as const,
      threshold: '75',
      turnstile: true,
    };
    expect(sameDraft(draft, portalDraft(saved))).toBe(false);
    expect(portalInput(draft, saved)).toMatchObject({
      title: null,
      welcome: 'Benvenuti',
      primary_color: null,
      default_locale: 'it',
      completion_threshold: 0.75,
      turnstile: true,
    });
  });

  it('keeps the texts per language: trimmed, blanks as null, a language with none left out', () => {
    const draft = portalDraft(saved);
    const edited = {
      ...draft,
      translations: {
        ...draft.translations,
        en: { title: '  ', welcome: '' },
        es: { title: ' Academia ', welcome: '' },
        it: { title: '', welcome: ' Ciao\n' },
      },
    };
    expect(sameDraft(edited, draft)).toBe(false);
    expect(portalInput(edited, saved).translations).toEqual({
      es: { title: 'Academia', welcome: null },
      it: { title: null, welcome: 'Ciao' },
    });
    // Empty texts of a language are the same as no texts for it.
    const empty = {
      ...draft,
      translations: { ...draft.translations, es: { title: '', welcome: '' } },
    };
    expect(sameDraft(empty, draft)).toBe(true);
    expect(sameDraft({ ...draft, translations: {} }, draft)).toBe(false);
  });

  it('offers the languages other than the base, the base too while a translation is saved in it', () => {
    expect(portalTextLocales('it', {})).toEqual(['en', 'es']);
    expect(portalTextLocales('en', { en: { title: 'Academy', welcome: '' } })).toEqual([
      'it',
      'es',
      'en',
    ]);
    expect(portalTextLocales('en', { en: { title: ' ', welcome: '' } })).toEqual(['it', 'es']);
    // The base language changed in the draft: an unsaved translation in it stays visible.
    expect(portalTextLocales('en', {}, { en: { title: 'Academy', welcome: '' } })).toEqual([
      'it',
      'es',
      'en',
    ]);
    // Base language unknown (no contacts:read): every language.
    expect(portalTextLocales(null, {})).toEqual(['en', 'it', 'es']);
  });

  it('accepts whole percentages from 50 to 100 and #rrggbb colors', () => {
    expect(['50', '90', '100', ' 60 '].map(parseThreshold)).toEqual([50, 90, 100, 60]);
    expect(['49', '101', '', '9.5', '-60', 'abc', '1000'].map(parseThreshold)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(['', '#1E6B52', '#abcdef'].map(colorValid)).toEqual([true, true, true]);
    expect(['blue', '#abc', '1e6b52', '#1e6b52 '].map(colorValid)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(
      portalDraftErrors({ ...portalDraft(saved), threshold: '30', primary_color: '#12' }),
    ).toEqual({ threshold: true, primary_color: true });
    expect(portalDraftErrors(portalDraft(saved))).toEqual({
      threshold: false,
      primary_color: false,
    });
  });
});

const course = (status: Course['status'], published: number) =>
  ({ status, published_lesson_count: published }) as Course;

const status = (domain: PortalStatus['domain'], url: string | null = null): PortalStatus => ({
  domain,
  url,
  turnstile_available: false,
});

describe('go-live checklist', () => {
  it('needs the portal on, a verified domain and a published course with a published lesson', () => {
    const verified = status(
      {
        hostname: 'corsi.example.com',
        status: 'verified',
        verified_at: '2026-12-16T00:00:00.000Z',
      },
      'https://corsi.example.com',
    );
    expect(portalChecklist(saved, verified, true)).toEqual({
      enabled: 'done',
      domain: 'done',
      course: 'done',
      contacts: 'check',
    });
    expect(
      portalChecklist(
        { ...saved, enabled: false },
        status({ hostname: 'corsi.example.com', status: 'pending', verified_at: null }),
        false,
      ),
    ).toEqual({ enabled: 'todo', domain: 'todo', course: 'todo', contacts: 'check' });
    expect(portalChecklist(saved, status(null), true).domain).toBe('todo');
    expect(hasLiveCourse([course('published', 0), course('draft', 3)])).toBe(false);
    expect(hasLiveCourse([course('draft', 1), course('published', 2)])).toBe(true);
    expect(hasLiveCourse([])).toBe(false);
  });

  it('tells the local dev mirror from the verified domain', () => {
    expect(isDevAddress(status(null, 'http://127.0.0.1:8906/_portal/demo'))).toBe(true);
    expect(
      isDevAddress(
        status({ hostname: 'c.example.com', status: 'pending', verified_at: null }, 'http://x'),
      ),
    ).toBe(true);
    expect(
      isDevAddress(
        status(
          { hostname: 'c.example.com', status: 'verified', verified_at: null },
          'https://c.example.com',
        ),
      ),
    ).toBe(false);
    expect(isDevAddress(status(null))).toBe(false);
  });
});

const session = (over: Partial<ContactPortalSession>): ContactPortalSession => ({
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  origin: 'link',
  device: 'Chrome on macOS',
  ip: null,
  user_agent: null,
  country: null,
  created_at: '2026-12-01T10:00:00.000Z',
  last_seen_at: '2026-12-01T10:00:00.000Z',
  expires_at: '2026-12-08T10:00:00.000Z',
  revoked_at: null,
  active: true,
  ...over,
});

describe('student sessions', () => {
  it('names the state: active, closed by a revoke, or expired', () => {
    expect(sessionState(session({}))).toBe('active');
    expect(sessionState(session({ active: false, revoked_at: '2026-12-02T10:00:00.000Z' }))).toBe(
      'revoked',
    );
    expect(sessionState(session({ active: false }))).toBe('expired');
  });

  it('finds the last access among all sessions, null when none', () => {
    expect(lastAccess([])).toBeNull();
    expect(
      lastAccess([
        session({ last_seen_at: '2026-12-03T08:00:00.000Z' }),
        session({ last_seen_at: '2026-12-05T09:30:00.000Z', active: false }),
        session({ last_seen_at: '2026-12-04T23:59:00.000Z' }),
      ]),
    ).toBe('2026-12-05T09:30:00.000Z');
  });
});
