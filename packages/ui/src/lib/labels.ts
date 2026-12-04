import { DEFAULT_LOCALE, matchLocale, type Locale } from '@amable/i18n/locale';

/** Screen-reader labels built into the components, in the language of the page (`<html lang>`). */
const LABELS = {
  en: {
    close: 'Close',
    loading: 'Loading',
    openNavigation: 'Open navigation',
    closeNavigation: 'Close navigation',
    resizeSidebar: 'Resize sidebar',
  },
  it: {
    close: 'Chiudi',
    loading: 'Caricamento',
    openNavigation: 'Apri il menu',
    closeNavigation: 'Chiudi il menu',
    resizeSidebar: 'Ridimensiona la barra laterale',
  },
  es: {
    close: 'Cerrar',
    loading: 'Cargando',
    openNavigation: 'Abrir el menú',
    closeNavigation: 'Cerrar el menú',
    resizeSidebar: 'Cambiar el ancho de la barra lateral',
  },
} satisfies Record<Locale, Record<string, string>>;

export function pageLocale(): Locale {
  return matchLocale(document.documentElement.lang) ?? DEFAULT_LOCALE;
}

export function uiLabel(key: keyof (typeof LABELS)['en']): string {
  return LABELS[pageLocale()][key];
}
