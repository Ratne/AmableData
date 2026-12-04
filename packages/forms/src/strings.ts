import type { Locale } from '@amable/i18n/locale';
import type { FieldErrorCode } from './validate';

/** Visitor-facing strings of the widget and the hosted page (the SPA catalogs don't ship to customer sites). */
export interface WidgetStrings {
  submit: string;
  submitting: string;
  next: string;
  back: string;
  step: string;
  success: string;
  select: string;
  /** aria-label of the phone country-prefix selector. */
  phoneCountry: string;
  /** "No prefix" entry of the phone country selector. */
  phoneNoPrefix: string;
  /** aria-label of the address suggestions listbox. */
  addressSuggestions: string;
  fixErrors: string;
  genericError: string;
  networkError: string;
  turnstileFailed: string;
  domainNotAllowed: string;
  notFound: string;
  loadError: string;
  previewNotice: string;
  fieldErrors: Record<FieldErrorCode, string>;
}

const en: WidgetStrings = {
  submit: 'Submit',
  submitting: 'Sending…',
  next: 'Next',
  back: 'Back',
  step: 'Step {n} of {total}',
  success: 'Thank you! Your submission has been received.',
  select: 'Select…',
  phoneCountry: 'Country code',
  phoneNoPrefix: 'No prefix',
  addressSuggestions: 'Address suggestions',
  fixErrors: 'Please check the highlighted fields.',
  genericError: 'Something went wrong. Please try again.',
  networkError: 'Network error. Please check your connection and try again.',
  turnstileFailed: 'The anti-spam check failed. Please try again.',
  domainNotAllowed: 'This form cannot be used on this website.',
  notFound: 'This form is not available.',
  loadError: 'The form could not be loaded.',
  previewNotice: 'Preview — submissions are disabled.',
  fieldErrors: {
    required: 'This field is required.',
    invalid_email: 'Enter a valid email address.',
    invalid_phone: 'Enter a valid phone number.',
    invalid_number: 'Enter a number.',
    too_small: 'The value is too small.',
    too_large: 'The value is too large.',
    too_long: 'The text is too long.',
    invalid_date: 'Enter a valid date.',
    invalid_option: 'Choose one of the options.',
    invalid_value: 'The value is not valid.',
  },
};

const it: WidgetStrings = {
  submit: 'Invia',
  submitting: 'Invio in corso…',
  next: 'Avanti',
  back: 'Indietro',
  step: 'Passo {n} di {total}',
  success: 'Grazie! Abbiamo ricevuto la tua richiesta.',
  select: 'Seleziona…',
  phoneCountry: 'Prefisso internazionale',
  phoneNoPrefix: 'Senza prefisso',
  addressSuggestions: 'Suggerimenti di indirizzo',
  fixErrors: 'Controlla i campi evidenziati.',
  genericError: 'Si è verificato un errore. Riprova.',
  networkError: 'Errore di rete. Controlla la connessione e riprova.',
  turnstileFailed: 'La verifica anti-spam non è riuscita. Riprova.',
  domainNotAllowed: 'Questo form non può essere usato su questo sito.',
  notFound: 'Questo form non è disponibile.',
  loadError: 'Impossibile caricare il form.',
  previewNotice: 'Anteprima — l’invio è disattivato.',
  fieldErrors: {
    required: 'Campo obbligatorio.',
    invalid_email: 'Inserisci un indirizzo email valido.',
    invalid_phone: 'Inserisci un numero di telefono valido.',
    invalid_number: 'Inserisci un numero.',
    too_small: 'Il valore è troppo basso.',
    too_large: 'Il valore è troppo alto.',
    too_long: 'Il testo è troppo lungo.',
    invalid_date: 'Inserisci una data valida.',
    invalid_option: 'Scegli una delle opzioni.',
    invalid_value: 'Il valore non è valido.',
  },
};

const es: WidgetStrings = {
  submit: 'Enviar',
  submitting: 'Enviando…',
  next: 'Siguiente',
  back: 'Atrás',
  step: 'Paso {n} de {total}',
  success: '¡Gracias! Hemos recibido tu respuesta.',
  select: 'Selecciona…',
  phoneCountry: 'Código de país',
  phoneNoPrefix: 'Sin código de país',
  addressSuggestions: 'Sugerencias de direcciones',
  fixErrors: 'Revisa los campos marcados.',
  genericError: 'Algo salió mal. Inténtalo de nuevo.',
  networkError: 'Error de red. Revisa tu conexión e inténtalo de nuevo.',
  turnstileFailed: 'No se pudo completar la verificación antispam. Inténtalo de nuevo.',
  domainNotAllowed: 'Este formulario no se puede usar en este sitio web.',
  notFound: 'Este formulario no está disponible.',
  loadError: 'No se pudo cargar el formulario.',
  previewNotice: 'Vista previa — los envíos están desactivados.',
  fieldErrors: {
    required: 'Este campo es obligatorio.',
    invalid_email: 'Escribe un correo electrónico válido.',
    invalid_phone: 'Escribe un número de teléfono válido.',
    invalid_number: 'Escribe un número.',
    too_small: 'El valor es demasiado bajo.',
    too_large: 'El valor es demasiado alto.',
    too_long: 'El texto es demasiado largo.',
    invalid_date: 'Escribe una fecha válida.',
    invalid_option: 'Elige una de las opciones.',
    invalid_value: 'El valor no es válido.',
  },
};

export type WidgetLocale = Locale;

export const WIDGET_STRINGS: Readonly<Record<WidgetLocale, WidgetStrings>> = { en, it, es };

export { acceptLanguageTags, resolvePublicLocale as resolveWidgetLocale } from '@amable/i18n/locale';
