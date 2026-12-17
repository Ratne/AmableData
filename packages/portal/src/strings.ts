import type { Locale } from '@amable/i18n/locale';

/**
 * Student-facing texts of the portal (not in packages/i18n: the admin
 * catalogs never ship to students). Every language has every key; `{name}`
 * placeholders are filled with `interpolate` of `@amable/i18n/locale`.
 */
export interface PortalStrings {
  /** `<noscript>` of the page. */
  noScript: string;
  loading: string;
  /** Portal switched off or not set up. */
  unavailableTitle: string;
  unavailableText: string;
  /** Unknown address on the portal hostname. */
  notFoundTitle: string;
  notFoundText: string;
  /** `{page} · {name}` of the browser tab. */
  pageTitle: string;
  skipToContent: string;
  navCourses: string;
  navProfile: string;
  /** Alt text of the workspace logo. */
  logoAlt: string;
  retry: string;
  networkError: string;
  serverError: string;
  rateLimited: string;
  forbiddenTitle: string;
  forbiddenText: string;
  sessionEnded: string;
  signedOut: string;
  backToCourses: string;

  signInTitle: string;
  signInIntro: string;
  emailLabel: string;
  invalidEmail: string;
  sendLink: string;
  sending: string;
  linkSentTitle: string;
  linkSentText: string;
  useOtherEmail: string;
  withPassword: string;
  withLink: string;
  passwordLabel: string;
  passwordRequired: string;
  signIn: string;
  signingIn: string;
  invalidCredentials: string;
  passwordLoginOff: string;
  linkInvalid: string;
  linkContinueTitle: string;
  linkContinueText: string;
  linkContinue: string;
  /** `{email}`: the account already signed in on this device when a link is opened. */
  linkSwitchText: string;
  /** `{email}`: keep that account and leave the link unused. */
  linkStay: string;
  turnstileRequired: string;
  turnstileLabel: string;

  catalogTitle: string;
  otherCourses: string;
  lessonsOne: string;
  lessonsOther: string;

  coursesCrumb: string;
  startCourse: string;
  continueCourse: string;
  reviewCourse: string;
  textLesson: string;

  videoProcessingTitle: string;
  videoProcessingText: string;
  videoFailed: string;
  videoUnsupported: string;
  quality: string;
  qualityAuto: string;
  qualityAutoNow: string;
  chapters: string;
  attachments: string;
  download: string;
  previousLesson: string;
  nextLesson: string;
  /** `{time}`: where the video starts again. */
  resumedAt: string;
  restart: string;
  markCompleted: string;
  markNotCompleted: string;
  lessonCompleted: string;
  lessonStarted: string;
  completeFailed: string;
  /** `{percent}` of the published lessons completed. */
  courseProgress: string;
  courseCompleted: string;

  profileTitle: string;
  signedInAs: string;
  languageHeading: string;
  languageLabel: string;
  languageAuto: string;
  save: string;
  saving: string;
  languageSaved: string;
  passwordHeading: string;
  passwordIntroSet: string;
  passwordIntroChange: string;
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  passwordHint: string;
  passwordMismatch: string;
  passwordTooShort: string;
  passwordTooLong: string;
  passwordBreached: string;
  currentRequired: string;
  wrongCurrent: string;
  savePassword: string;
  passwordSaved: string;
  sessionsHeading: string;
  sessionsNote: string;
  signOut: string;
  signingOut: string;
}

export const PORTAL_STRINGS: Readonly<Record<Locale, PortalStrings>> = {
  en: {
    noScript: 'Turn on JavaScript to use the courses.',
    loading: 'Loading…',
    unavailableTitle: 'Courses not available',
    unavailableText: 'This page is not available at the moment.',
    notFoundTitle: 'Page not found',
    notFoundText: 'The address you opened does not exist.',
    pageTitle: '{page} · {name}',
    skipToContent: 'Skip to content',
    navCourses: 'My courses',
    navProfile: 'Profile',
    logoAlt: '{name} logo',
    retry: 'Try again',
    networkError: 'We could not connect. Check your connection and try again.',
    serverError: 'Something went wrong. Please try again in a moment.',
    rateLimited: 'Too many attempts. Try again in a few minutes.',
    forbiddenTitle: 'You do not have access to this content',
    forbiddenText: 'If you think this is a mistake, contact whoever enrolled you in the course.',
    sessionEnded: 'Your session has ended. Sign in again to continue.',
    signedOut: 'You are signed out.',
    backToCourses: 'Back to my courses',

    signInTitle: 'Sign in to your courses',
    signInIntro:
      'Enter the email you signed up with and we will send you a link to sign in, no password needed.',
    emailLabel: 'Email',
    invalidEmail: 'Enter a valid email address.',
    sendLink: 'Send me the link',
    sending: 'Sending…',
    linkSentTitle: 'Check your inbox',
    linkSentText:
      'If {email} has access to the courses, we have sent a sign-in link to that address. The link works once and expires in 15 minutes. Check your spam folder too.',
    useOtherEmail: 'Use another address',
    withPassword: 'Sign in with a password',
    withLink: 'Sign in with an email link',
    passwordLabel: 'Password',
    passwordRequired: 'Enter your password.',
    signIn: 'Sign in',
    signingIn: 'Signing in…',
    invalidCredentials: 'Wrong email or password.',
    passwordLoginOff: 'Password sign-in is not available. Ask for an email link instead.',
    linkInvalid:
      'This link is not valid any more or has already been used. Ask for a new one below.',
    linkContinueTitle: 'Sign in to the portal',
    linkContinueText: 'Press Continue to sign in with the link you received by email.',
    linkContinue: 'Continue',
    linkSwitchText:
      'This device is already signed in as {email}. Press Continue to sign in with the link you received by email instead.',
    linkStay: 'Stay signed in as {email}',
    turnstileRequired: 'Complete the check above and try again.',
    turnstileLabel: 'Security check',

    catalogTitle: 'My courses',
    otherCourses: 'Other courses',
    lessonsOne: '1 lesson',
    lessonsOther: '{count} lessons',

    coursesCrumb: 'Courses',
    startCourse: 'Start the course',
    continueCourse: 'Continue the course',
    reviewCourse: 'Review the course',
    textLesson: 'Reading',

    videoProcessingTitle: 'Video being processed',
    videoProcessingText: 'The video will be ready soon. Come back to this page in a few minutes.',
    videoFailed: 'The video could not be loaded.',
    videoUnsupported: 'This browser cannot play the video. Try an up-to-date browser.',
    quality: 'Quality',
    qualityAuto: 'Auto',
    qualityAutoNow: 'Auto ({quality})',
    chapters: 'Chapters',
    attachments: 'Attachments',
    download: 'Download',
    previousLesson: 'Previous lesson',
    nextLesson: 'Next lesson',
    resumedAt: 'The video picks up where you left off ({time}).',
    restart: 'Start over',
    markCompleted: 'Mark as completed',
    markNotCompleted: 'Mark as not completed',
    lessonCompleted: 'Completed',
    lessonStarted: 'Started',
    completeFailed: 'We could not save it. Try again.',
    courseProgress: '{percent}% complete',
    courseCompleted: 'Course completed',

    profileTitle: 'Profile',
    signedInAs: 'Signed in as {email}',
    languageHeading: 'Language',
    languageLabel: 'Language of the courses',
    languageAuto: 'Automatic',
    save: 'Save',
    saving: 'Saving…',
    languageSaved: 'Language updated.',
    passwordHeading: 'Password',
    passwordIntroSet: 'Set a password to sign in without waiting for the email link.',
    passwordIntroChange: 'Change the password you sign in with.',
    currentPassword: 'Current password',
    newPassword: 'New password',
    confirmPassword: 'Repeat the new password',
    passwordHint: 'At least 12 characters.',
    passwordMismatch: 'The two passwords do not match.',
    passwordTooShort: 'The password needs at least 12 characters.',
    passwordTooLong: 'The password can have at most 256 characters.',
    passwordBreached: 'This password appears in lists of stolen passwords. Choose another one.',
    currentRequired: 'Enter your current password.',
    wrongCurrent: 'The current password is not correct.',
    savePassword: 'Save password',
    passwordSaved: 'Password saved. Your other devices have been signed out.',
    sessionsHeading: 'Devices',
    sessionsNote:
      'You stay signed in on this device for up to 30 days, or until 7 days pass without a visit. Changing the password signs out your other devices.',
    signOut: 'Sign out',
    signingOut: 'Signing out…',
  },
  it: {
    noScript: 'Attiva JavaScript per usare i corsi.',
    loading: 'Caricamento…',
    unavailableTitle: 'Corsi non disponibili',
    unavailableText: 'Questa pagina al momento non è disponibile.',
    notFoundTitle: 'Pagina non trovata',
    notFoundText: "L'indirizzo che hai aperto non esiste.",
    pageTitle: '{page} · {name}',
    skipToContent: 'Vai al contenuto',
    navCourses: 'I miei corsi',
    navProfile: 'Profilo',
    logoAlt: 'Logo di {name}',
    retry: 'Riprova',
    networkError: 'Connessione non riuscita. Controlla la rete e riprova.',
    serverError: 'Qualcosa non ha funzionato. Riprova tra poco.',
    rateLimited: 'Troppi tentativi. Riprova tra qualche minuto.',
    forbiddenTitle: 'Non hai accesso a questo contenuto',
    forbiddenText: 'Se pensi che sia un errore, scrivi a chi ti ha iscritto al corso.',
    sessionEnded: 'La sessione è scaduta. Accedi di nuovo per continuare.',
    signedOut: 'Sei uscito dal portale.',
    backToCourses: 'Torna ai miei corsi',

    signInTitle: 'Accedi ai tuoi corsi',
    signInIntro:
      "Scrivi l'email con cui ti sei iscritto: ti mandiamo un link per entrare, senza password.",
    emailLabel: 'Email',
    invalidEmail: 'Scrivi un indirizzo email valido.',
    sendLink: 'Inviami il link',
    sending: 'Invio in corso…',
    linkSentTitle: 'Controlla la posta',
    linkSentText:
      "Se l'indirizzo {email} ha accesso ai corsi, ti abbiamo inviato un link per entrare. Il link vale 15 minuti e si usa una sola volta. Se non lo trovi, guarda anche nello spam.",
    useOtherEmail: 'Usa un altro indirizzo',
    withPassword: 'Accedi con la password',
    withLink: 'Accedi con un link via email',
    passwordLabel: 'Password',
    passwordRequired: 'Scrivi la password.',
    signIn: 'Accedi',
    signingIn: 'Accesso in corso…',
    invalidCredentials: 'Email o password non corretti.',
    passwordLoginOff: "L'accesso con password non è attivo. Chiedi un link via email.",
    linkInvalid: 'Il link non è più valido o è già stato usato. Chiedine uno nuovo qui sotto.',
    linkContinueTitle: 'Accedi al portale',
    linkContinueText: 'Premi Continua per entrare con il link che hai ricevuto via email.',
    linkContinue: 'Continua',
    linkSwitchText:
      'Su questo dispositivo hai già fatto accesso come {email}. Premi Continua per entrare invece con il link che hai ricevuto via email.',
    linkStay: "Resta nell'account {email}",
    turnstileRequired: 'Completa la verifica qui sopra e riprova.',
    turnstileLabel: 'Verifica di sicurezza',

    catalogTitle: 'I miei corsi',
    otherCourses: 'Altri corsi',
    lessonsOne: '1 lezione',
    lessonsOther: '{count} lezioni',

    coursesCrumb: 'Corsi',
    startCourse: 'Inizia il corso',
    continueCourse: 'Continua il corso',
    reviewCourse: 'Rivedi il corso',
    textLesson: 'Lettura',

    videoProcessingTitle: 'Video in elaborazione',
    videoProcessingText: 'Il video sarà pronto a breve. Torna su questa pagina tra qualche minuto.',
    videoFailed: 'Non è stato possibile caricare il video.',
    videoUnsupported:
      'Questo browser non riesce a riprodurre il video. Prova con un browser aggiornato.',
    quality: 'Qualità',
    qualityAuto: 'Automatica',
    qualityAutoNow: 'Automatica ({quality})',
    chapters: 'Capitoli',
    attachments: 'Allegati',
    download: 'Scarica',
    previousLesson: 'Lezione precedente',
    nextLesson: 'Lezione successiva',
    resumedAt: "Il video riparte dal punto in cui l'avevi lasciato ({time}).",
    restart: 'Ricomincia',
    markCompleted: 'Segna come completata',
    markNotCompleted: 'Segna come non completata',
    lessonCompleted: 'Completata',
    lessonStarted: 'Iniziata',
    completeFailed: 'Non è stato possibile salvare. Riprova.',
    courseProgress: '{percent}% completato',
    courseCompleted: 'Corso completato',

    profileTitle: 'Profilo',
    signedInAs: 'Hai fatto accesso come {email}',
    languageHeading: 'Lingua',
    languageLabel: 'Lingua dei corsi',
    languageAuto: 'Automatica',
    save: 'Salva',
    saving: 'Salvataggio…',
    languageSaved: 'Lingua aggiornata.',
    passwordHeading: 'Password',
    passwordIntroSet: 'Imposta una password per entrare senza aspettare il link via email.',
    passwordIntroChange: 'Cambia la password con cui entri.',
    currentPassword: 'Password attuale',
    newPassword: 'Nuova password',
    confirmPassword: 'Ripeti la nuova password',
    passwordHint: 'Almeno 12 caratteri.',
    passwordMismatch: 'Le due password non coincidono.',
    passwordTooShort: 'La password deve avere almeno 12 caratteri.',
    passwordTooLong: 'La password può avere al massimo 256 caratteri.',
    passwordBreached: "Questa password compare in elenchi di password rubate. Scegline un'altra.",
    currentRequired: 'Scrivi la password attuale.',
    wrongCurrent: 'La password attuale non è corretta.',
    savePassword: 'Salva la password',
    passwordSaved: 'Password salvata. Gli altri dispositivi sono stati disconnessi.',
    sessionsHeading: 'Dispositivi',
    sessionsNote:
      'Su questo dispositivo resti collegato per 30 giorni al massimo, oppure finché passano 7 giorni senza visite. Se cambi la password, gli altri dispositivi vengono disconnessi.',
    signOut: 'Esci',
    signingOut: 'Uscita in corso…',
  },
  es: {
    noScript: 'Activa JavaScript para usar los cursos.',
    loading: 'Cargando…',
    unavailableTitle: 'Cursos no disponibles',
    unavailableText: 'Esta página no está disponible en este momento.',
    notFoundTitle: 'Página no encontrada',
    notFoundText: 'La dirección que has abierto no existe.',
    pageTitle: '{page} · {name}',
    skipToContent: 'Ir al contenido',
    navCourses: 'Mis cursos',
    navProfile: 'Perfil',
    logoAlt: 'Logo de {name}',
    retry: 'Reintentar',
    networkError: 'No se ha podido conectar. Revisa tu conexión y vuelve a intentarlo.',
    serverError: 'Algo ha fallado. Vuelve a intentarlo en un momento.',
    rateLimited: 'Demasiados intentos. Vuelve a intentarlo dentro de unos minutos.',
    forbiddenTitle: 'No tienes acceso a este contenido',
    forbiddenText: 'Si crees que es un error, escribe a quien te inscribió en el curso.',
    sessionEnded: 'Tu sesión ha caducado. Vuelve a entrar para continuar.',
    signedOut: 'Has cerrado la sesión.',
    backToCourses: 'Volver a mis cursos',

    signInTitle: 'Entra en tus cursos',
    signInIntro:
      'Escribe el email con el que te inscribiste y te enviaremos un enlace para entrar, sin contraseña.',
    emailLabel: 'Email',
    invalidEmail: 'Escribe una dirección de email válida.',
    sendLink: 'Envíame el enlace',
    sending: 'Enviando…',
    linkSentTitle: 'Revisa tu correo',
    linkSentText:
      'Si {email} tiene acceso a los cursos, le hemos enviado un enlace para entrar. El enlace vale 15 minutos y solo se puede usar una vez. Si no lo encuentras, mira también en spam.',
    useOtherEmail: 'Usar otra dirección',
    withPassword: 'Entrar con contraseña',
    withLink: 'Entrar con un enlace por email',
    passwordLabel: 'Contraseña',
    passwordRequired: 'Escribe tu contraseña.',
    signIn: 'Entrar',
    signingIn: 'Entrando…',
    invalidCredentials: 'Email o contraseña incorrectos.',
    passwordLoginOff: 'El acceso con contraseña no está activo. Pide un enlace por email.',
    linkInvalid: 'El enlace ya no es válido o ya se ha usado. Pide uno nuevo aquí abajo.',
    linkContinueTitle: 'Entra en el portal',
    linkContinueText: 'Pulsa Continuar para entrar con el enlace que has recibido por email.',
    linkContinue: 'Continuar',
    linkSwitchText:
      'En este dispositivo ya has entrado como {email}. Pulsa Continuar para entrar con el enlace que has recibido por email.',
    linkStay: 'Seguir con la cuenta {email}',
    turnstileRequired: 'Completa la verificación de arriba y vuelve a intentarlo.',
    turnstileLabel: 'Verificación de seguridad',

    catalogTitle: 'Mis cursos',
    otherCourses: 'Otros cursos',
    lessonsOne: '1 lección',
    lessonsOther: '{count} lecciones',

    coursesCrumb: 'Cursos',
    startCourse: 'Empezar el curso',
    continueCourse: 'Continuar el curso',
    reviewCourse: 'Repasar el curso',
    textLesson: 'Lectura',

    videoProcessingTitle: 'Vídeo en preparación',
    videoProcessingText:
      'El vídeo estará listo en breve. Vuelve a esta página dentro de unos minutos.',
    videoFailed: 'No se ha podido cargar el vídeo.',
    videoUnsupported:
      'Este navegador no puede reproducir el vídeo. Prueba con un navegador actualizado.',
    quality: 'Calidad',
    qualityAuto: 'Automática',
    qualityAutoNow: 'Automática ({quality})',
    chapters: 'Capítulos',
    attachments: 'Adjuntos',
    download: 'Descargar',
    previousLesson: 'Lección anterior',
    nextLesson: 'Lección siguiente',
    resumedAt: 'El vídeo sigue donde lo dejaste ({time}).',
    restart: 'Empezar de nuevo',
    markCompleted: 'Marcar como completada',
    markNotCompleted: 'Marcar como no completada',
    lessonCompleted: 'Completada',
    lessonStarted: 'Empezada',
    completeFailed: 'No se ha podido guardar. Vuelve a intentarlo.',
    courseProgress: '{percent}% completado',
    courseCompleted: 'Curso completado',

    profileTitle: 'Perfil',
    signedInAs: 'Has entrado como {email}',
    languageHeading: 'Idioma',
    languageLabel: 'Idioma de los cursos',
    languageAuto: 'Automático',
    save: 'Guardar',
    saving: 'Guardando…',
    languageSaved: 'Idioma actualizado.',
    passwordHeading: 'Contraseña',
    passwordIntroSet: 'Crea una contraseña para entrar sin esperar el enlace por email.',
    passwordIntroChange: 'Cambia la contraseña con la que entras.',
    currentPassword: 'Contraseña actual',
    newPassword: 'Nueva contraseña',
    confirmPassword: 'Repite la nueva contraseña',
    passwordHint: 'Al menos 12 caracteres.',
    passwordMismatch: 'Las dos contraseñas no coinciden.',
    passwordTooShort: 'La contraseña necesita al menos 12 caracteres.',
    passwordTooLong: 'La contraseña puede tener como máximo 256 caracteres.',
    passwordBreached: 'Esta contraseña aparece en listas de contraseñas robadas. Elige otra.',
    currentRequired: 'Escribe tu contraseña actual.',
    wrongCurrent: 'La contraseña actual no es correcta.',
    savePassword: 'Guardar contraseña',
    passwordSaved: 'Contraseña guardada. Se ha cerrado la sesión en tus otros dispositivos.',
    sessionsHeading: 'Dispositivos',
    sessionsNote:
      'En este dispositivo sigues conectado 30 días como máximo, o hasta que pasen 7 días sin visitas. Si cambias la contraseña, se cierra la sesión en los otros dispositivos.',
    signOut: 'Cerrar sesión',
    signingOut: 'Cerrando sesión…',
  },
};
