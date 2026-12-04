import type { BookingLocale, SlotRejection } from './types';
import type { AnswerError } from './validate';

/** Visitor-facing strings of the widget and the hosted pages (the SPA catalogs don't ship to customer sites). */
export interface BookingWidgetStrings {
  loading: string;
  notFound: string;
  loadError: string;
  pickDate: string;
  pickTime: string;
  noSlots: string;
  noSlotsMonth: string;
  timeZone: string;
  duration: string;
  minutes: string;
  previousMonth: string;
  nextMonth: string;
  back: string;
  next: string;
  givenName: string;
  familyName: string;
  email: string;
  phone: string;
  select: string;
  confirm: string;
  confirming: string;
  confirmedTitle: string;
  confirmedText: string;
  addToCalendarHint: string;
  manageLink: string;
  slotTaken: string;
  networkError: string;
  genericError: string;
  fixErrors: string;
  turnstileFailed: string;
  rateLimited: string;
  manageTitle: string;
  cancelledTitle: string;
  cancelledText: string;
  cancel: string;
  cancelReason: string;
  cancelConfirm: string;
  reschedule: string;
  rescheduledTitle: string;
  pastBooking: string;
  /** The event type does not let the invitee change the booking. */
  changeDisabled: string;
  weekdaysShort: [string, string, string, string, string, string, string];
  rejections: Record<SlotRejection, string>;
  fieldErrors: Record<AnswerError, string>;
}

const en: BookingWidgetStrings = {
  loading: 'Loading…',
  notFound: 'This booking page is not available.',
  loadError: 'The booking page could not be loaded.',
  pickDate: 'Select a date',
  pickTime: 'Select a time',
  noSlots: 'No times available on this day.',
  noSlotsMonth: 'No availability this month.',
  timeZone: 'Time zone',
  duration: 'Duration',
  minutes: '{n} min',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  back: 'Back',
  next: 'Next',
  givenName: 'First name',
  familyName: 'Last name',
  email: 'Email',
  phone: 'Phone',
  select: 'Select…',
  confirm: 'Confirm booking',
  confirming: 'Confirming…',
  confirmedTitle: 'You are booked',
  confirmedText: 'A confirmation email is on its way.',
  addToCalendarHint: 'You can cancel or reschedule from the link in the email.',
  manageLink: 'Manage this booking',
  slotTaken: 'This time was just taken. Please pick another one.',
  networkError: 'Network error. Please check your connection and try again.',
  genericError: 'Something went wrong. Please try again.',
  fixErrors: 'Please check the highlighted fields.',
  turnstileFailed: 'The anti-spam check failed. Please try again.',
  rateLimited: 'Too many attempts. Please wait a moment and retry.',
  manageTitle: 'Your booking',
  cancelledTitle: 'Booking cancelled',
  cancelledText: 'This booking has been cancelled.',
  cancel: 'Cancel booking',
  cancelReason: 'Reason (optional)',
  cancelConfirm: 'Yes, cancel it',
  reschedule: 'Reschedule',
  rescheduledTitle: 'Booking rescheduled',
  pastBooking: 'This booking can no longer be changed.',
  changeDisabled: 'To change this booking, please contact the host.',
  weekdaysShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  rejections: {
    no_hosts: 'This event has no available host.',
    too_soon: 'This time is too close. Please pick a later one.',
    too_far: 'This time is too far in the future.',
    out_of_schedule: 'This time is not available.',
    daily_limit: 'No more bookings are possible on this day.',
    slot_taken: 'This time was just taken. Please pick another one.',
  },
  fieldErrors: {
    required: 'This field is required.',
    invalid_email: 'Enter a valid email address.',
    invalid_phone: 'Enter a valid phone number.',
    invalid_number: 'Enter a number.',
    invalid_option: 'Choose one of the options.',
    too_long: 'The text is too long.',
    invalid_value: 'The value is not valid.',
  },
};

const it: BookingWidgetStrings = {
  loading: 'Caricamento…',
  notFound: 'Questa pagina di prenotazione non è disponibile.',
  loadError: 'Non è stato possibile caricare la pagina di prenotazione.',
  pickDate: 'Scegli una data',
  pickTime: 'Scegli un orario',
  noSlots: 'Nessun orario disponibile in questo giorno.',
  noSlotsMonth: 'Nessuna disponibilità in questo mese.',
  timeZone: 'Fuso orario',
  duration: 'Durata',
  minutes: '{n} min',
  previousMonth: 'Mese precedente',
  nextMonth: 'Mese successivo',
  back: 'Indietro',
  next: 'Avanti',
  givenName: 'Nome',
  familyName: 'Cognome',
  email: 'Email',
  phone: 'Telefono',
  select: 'Seleziona…',
  confirm: 'Conferma prenotazione',
  confirming: 'Conferma in corso…',
  confirmedTitle: 'Prenotazione confermata',
  confirmedText: 'Ti abbiamo inviato una email di conferma.',
  addToCalendarHint: 'Puoi annullare o spostare l’appuntamento dal link nella email.',
  manageLink: 'Gestisci la prenotazione',
  slotTaken: 'Questo orario è appena stato prenotato. Scegline un altro.',
  networkError: 'Errore di rete. Controlla la connessione e riprova.',
  genericError: 'Qualcosa è andato storto. Riprova.',
  fixErrors: 'Controlla i campi evidenziati.',
  turnstileFailed: 'Il controllo anti-spam non è riuscito. Riprova.',
  rateLimited: 'Troppi tentativi. Attendi qualche istante e riprova.',
  manageTitle: 'La tua prenotazione',
  cancelledTitle: 'Prenotazione annullata',
  cancelledText: 'Questa prenotazione è stata annullata.',
  cancel: 'Annulla prenotazione',
  cancelReason: 'Motivo (facoltativo)',
  cancelConfirm: 'Sì, annulla',
  reschedule: 'Sposta',
  rescheduledTitle: 'Prenotazione spostata',
  pastBooking: 'Questa prenotazione non può più essere modificata.',
  changeDisabled: "Per modificare questa prenotazione contatta l'organizzatore.",
  weekdaysShort: ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'],
  rejections: {
    no_hosts: 'Nessun organizzatore disponibile per questo evento.',
    too_soon: 'Questo orario è troppo vicino. Scegline uno successivo.',
    too_far: 'Questo orario è troppo lontano nel tempo.',
    out_of_schedule: 'Questo orario non è disponibile.',
    daily_limit: 'Non sono possibili altre prenotazioni in questo giorno.',
    slot_taken: 'Questo orario è appena stato prenotato. Scegline un altro.',
  },
  fieldErrors: {
    required: 'Campo obbligatorio.',
    invalid_email: 'Inserisci un indirizzo email valido.',
    invalid_phone: 'Inserisci un numero di telefono valido.',
    invalid_number: 'Inserisci un numero.',
    invalid_option: 'Scegli una delle opzioni.',
    too_long: 'Il testo è troppo lungo.',
    invalid_value: 'Il valore non è valido.',
  },
};

const es: BookingWidgetStrings = {
  loading: 'Cargando…',
  notFound: 'Esta página de reservas no está disponible.',
  loadError: 'No se pudo cargar la página de reservas.',
  pickDate: 'Elige una fecha',
  pickTime: 'Elige una hora',
  noSlots: 'No hay horas disponibles este día.',
  noSlotsMonth: 'No hay disponibilidad este mes.',
  timeZone: 'Zona horaria',
  duration: 'Duración',
  minutes: '{n} min',
  previousMonth: 'Mes anterior',
  nextMonth: 'Mes siguiente',
  back: 'Atrás',
  next: 'Siguiente',
  givenName: 'Nombre',
  familyName: 'Apellidos',
  email: 'Correo electrónico',
  phone: 'Teléfono',
  select: 'Selecciona…',
  confirm: 'Confirmar reserva',
  confirming: 'Confirmando…',
  confirmedTitle: 'Reserva confirmada',
  confirmedText: 'Te enviamos un correo de confirmación.',
  addToCalendarHint: 'Puedes cancelar o reprogramar desde el enlace del correo.',
  manageLink: 'Gestionar esta reserva',
  slotTaken: 'Esta hora se acaba de reservar. Elige otra.',
  networkError: 'Error de red. Revisa tu conexión e inténtalo de nuevo.',
  genericError: 'Algo salió mal. Inténtalo de nuevo.',
  fixErrors: 'Revisa los campos marcados.',
  turnstileFailed: 'No se pudo completar la verificación antispam. Inténtalo de nuevo.',
  rateLimited: 'Demasiados intentos. Espera un momento e inténtalo de nuevo.',
  manageTitle: 'Tu reserva',
  cancelledTitle: 'Reserva cancelada',
  cancelledText: 'Esta reserva se ha cancelado.',
  cancel: 'Cancelar reserva',
  cancelReason: 'Motivo (opcional)',
  cancelConfirm: 'Sí, cancelar',
  reschedule: 'Reprogramar',
  rescheduledTitle: 'Reserva reprogramada',
  pastBooking: 'Esta reserva ya no se puede cambiar.',
  changeDisabled: 'Para cambiar esta reserva, ponte en contacto con el organizador.',
  weekdaysShort: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'],
  rejections: {
    no_hosts: 'No hay ningún organizador disponible para este evento.',
    too_soon: 'Falta muy poco para esta hora. Elige una más tarde.',
    too_far: 'Esta fecha está demasiado lejos.',
    out_of_schedule: 'Esta hora no está disponible.',
    daily_limit: 'No se admiten más reservas este día.',
    slot_taken: 'Esta hora se acaba de reservar. Elige otra.',
  },
  fieldErrors: {
    required: 'Este campo es obligatorio.',
    invalid_email: 'Escribe un correo electrónico válido.',
    invalid_phone: 'Escribe un número de teléfono válido.',
    invalid_number: 'Escribe un número.',
    invalid_option: 'Elige una de las opciones.',
    too_long: 'El texto es demasiado largo.',
    invalid_value: 'El valor no es válido.',
  },
};

export const BOOKING_WIDGET_STRINGS: Readonly<Record<BookingLocale, BookingWidgetStrings>> = { en, it, es };

export {
  acceptLanguageTags as acceptLanguageList,
  resolvePublicLocale as resolveBookingLocale,
} from '@amable/i18n/locale';
