import { isLocale, LOCALE_NAMES, type Locale } from '@amable/i18n/locale';
import type { PortalConfig, PortalMe, PortalTexts, PortalTrack } from '../types';

/**
 * Language of the app. Signed in: the student's language as the core resolves
 * it (account choice, contact language, browser, portal default). Before
 * sign-in: the page language of the config (browser, portal default,
 * workspace). Never a language the portal does not offer.
 */
export function uiLocale(
  config: Pick<PortalConfig, 'locale' | 'locales'>,
  me: Pick<PortalMe, 'locale'> | null,
): Locale {
  const wanted = me?.locale ?? config.locale;
  if (config.locales.includes(wanted)) return wanted;
  return config.locales.includes(config.locale) ? config.locale : (config.locales[0] ?? 'en');
}

/** Title and welcome text in the app language; the page ones when the config has none for it. */
export function portalTexts(
  config: Pick<PortalConfig, 'name' | 'welcome' | 'texts'>,
  locale: Locale,
): PortalTexts {
  return config.texts[locale] ?? { name: config.name, welcome: config.welcome };
}

/** Value of the language menu of the profile: `''` is "automatic" (null on the API). */
export function localeChoice(value: string): Locale | null {
  return isLocale(value) ? value : null;
}

/** Name of a language in that language (subtitle menu, language menu). */
export function localeName(locale: Locale): string {
  return LOCALE_NAMES[locale];
}

/** Chapters of the video: the track in the student's language, else the first one. */
export function chapterTrack(tracks: readonly PortalTrack[], locale: Locale): PortalTrack | null {
  const chapters = tracks.filter((track) => track.kind === 'chapters');
  return chapters.find((track) => track.locale === locale) ?? chapters[0] ?? null;
}
