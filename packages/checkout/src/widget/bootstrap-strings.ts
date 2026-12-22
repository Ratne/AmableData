import type { Locale } from '@amable/i18n/locale';

export const CHECKOUT_BOOTSTRAP_MESSAGES = {
  en: {
    loading: 'Loading checkout…',
    loadError: 'The checkout could not be loaded.',
    notFound: 'This checkout is not available.',
  },
  it: {
    loading: 'Caricamento del checkout…',
    loadError: 'Impossibile caricare il checkout.',
    notFound: 'Questo checkout non è disponibile.',
  },
  es: {
    loading: 'Cargando la página de pago…',
    loadError: 'No se pudo cargar la página de pago.',
    notFound: 'Esta página de pago no está disponible.',
  },
} satisfies Record<Locale, { loading: string; loadError: string; notFound: string }>;
