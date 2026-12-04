import { renderEmailLayout, type EmailBlock } from './email-layout';
import type { Locale } from './locale';

export { escapeHtml } from './email-layout';

/**
 * System (transactional) email templates in every supported language.
 *
 * Every template yields subject + HTML + plain text. Variables are HTML-escaped
 * in the HTML part; the layout is the shared one of `email-layout.ts`.
 */

export interface SystemEmailVars {
  magic_link: { url: string; minutes: number };
  email_code: { code: string; minutes: number };
  password_reset: { url: string };
  password_changed: Record<string, never>;
  new_device: { device: string; location: string; time: string };
  mfa_changed: { method: 'recovery_codes' | 'email' | 'totp' };
  mfa_reset_scheduled: { until: string; cancelUrl: string };
  mfa_reset_cancelled: Record<string, never>;
  mfa_reset_done: Record<string, never>;
  otp_failed: { device: string; time: string };
  account_locked: { until: string };
  invite: { tenant: string; inviter: string; role: string; url: string; days: number };
  role_changed: { tenant: string; role: string };
  email_change_verify: { url: string };
  email_changed: { newEmail: string };
  support_access_started: { tenant: string; staff: string; until: string };
  esign_declined: { document: string; signer: string; reason: string; url: string };
}

export type SystemEmailKind = keyof SystemEmailVars;

export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

interface TemplateCopy {
  subject: string;
  /** Paragraphs; `{var}` placeholders. */
  body: string[];
  /** Optional call to action. */
  action?: { label: string; urlVar: string };
  /** Highlighted value (e.g. the OTP code). */
  highlightVar?: string;
  footer?: string;
}

type Templates = { [K in SystemEmailKind]: TemplateCopy };

const securityFooterEn = 'If this was not you, reset your password and contact your administrator.';
const securityFooterIt = "Se non sei stato tu, reimposta la password e contatta l'amministratore.";
const securityFooterEs = 'Si no fuiste tú, restablece tu contraseña y ponte en contacto con tu administrador.';

/** `{method}` of `mfa_changed`. */
const mfaMethods: Record<Locale, Record<SystemEmailVars['mfa_changed']['method'], string>> = {
  en: { recovery_codes: 'recovery codes', email: 'email', totp: 'TOTP' },
  it: { recovery_codes: 'codici di recupero', email: 'email', totp: 'app di autenticazione' },
  es: { recovery_codes: 'códigos de recuperación', email: 'correo electrónico', totp: 'app de autenticación' },
};

const templates: Record<Locale, Templates> = {
  en: {
    magic_link: {
      subject: 'Your sign-in link',
      body: ['Use the button below to sign in. The link works once and expires in {minutes} minutes.'],
      action: { label: 'Sign in', urlVar: 'url' },
      footer: 'If you did not request this, you can ignore this email.',
    },
    email_code: {
      subject: 'Your verification code: {code}',
      body: ['Your verification code is below. It expires in {minutes} minutes.'],
      highlightVar: 'code',
      footer: 'Never share this code. We will never ask for it.',
    },
    password_reset: {
      subject: 'Reset your password',
      body: ['Someone asked to reset the password of your account. The link expires in 1 hour and works once.'],
      action: { label: 'Choose a new password', urlVar: 'url' },
      footer: 'If you did not request this, ignore this email: your password stays the same.',
    },
    password_changed: {
      subject: 'Your password was changed',
      body: ['The password of your account was just changed and every other session was signed out.'],
      footer: securityFooterEn,
    },
    new_device: {
      subject: 'New sign-in to your account',
      body: ['We noticed a new sign-in: {device}, {location}, at {time}.'],
      footer: securityFooterEn,
    },
    mfa_changed: {
      subject: 'Two-factor authentication updated',
      body: ['Your two-factor authentication settings changed (method: {method}).'],
      footer: securityFooterEn,
    },
    mfa_reset_scheduled: {
      subject: 'Your second factor will be removed on {until}',
      body: [
        'Someone confirmed with a code sent to this address that the second factor of your account was lost.',
        'On {until} the authenticator and the recovery codes will be removed, every session will be signed out and a new second factor will be set up at the next sign-in.',
        'If this was not you, cancel now. Signing in with your authenticator or a recovery code also cancels the request.',
      ],
      action: { label: 'Cancel the request', urlVar: 'cancelUrl' },
      footer: 'If this was not you, also change your password: whoever asked can read this mailbox.',
    },
    mfa_reset_cancelled: {
      subject: 'Second factor recovery cancelled',
      body: ['The request to remove the second factor of your account was cancelled. Nothing changes.'],
      footer: securityFooterEn,
    },
    mfa_reset_done: {
      subject: 'Your second factor was removed',
      body: [
        'As requested 24 hours ago, the second factor and the recovery codes of your account were removed and every session was signed out.',
        'At the next sign-in you will set up a new second factor and receive new recovery codes.',
      ],
      footer: securityFooterEn,
    },
    otp_failed: {
      subject: 'Failed sign-in attempt',
      body: [
        'A sign-in to your account was cancelled after 3 wrong verification codes ({device}, {time}).',
        'Your password was entered correctly: consider changing it.',
      ],
      footer: securityFooterEn,
    },
    account_locked: {
      subject: 'Your account is temporarily locked',
      body: ['After repeated failed verifications your account is locked until {until}.'],
      footer: securityFooterEn,
    },
    invite: {
      subject: '{inviter} invited you to {tenant}',
      body: ['{inviter} invited you to join {tenant} as {role}. The invitation is valid for {days} days.'],
      action: { label: 'Accept invitation', urlVar: 'url' },
    },
    role_changed: {
      subject: 'Your role in {tenant} changed',
      body: ['Your role in {tenant} is now {role}.'],
    },
    email_change_verify: {
      subject: 'Confirm your new email address',
      body: ['Confirm this address to make it the sign-in email of your account. The link expires in 1 hour.'],
      action: { label: 'Confirm email', urlVar: 'url' },
    },
    email_changed: {
      subject: 'Your sign-in email was changed',
      body: ['The sign-in email of your account was changed to {newEmail}.'],
      footer: securityFooterEn,
    },
    support_access_started: {
      subject: 'Support is now accessing {tenant}',
      body: [
        '{staff} from amabledata support just entered {tenant} through the assisted access you granted.',
        'Access ends at {until} at the latest. You can revoke it at any time from the Support page.',
      ],
      footer: 'If nobody in your team asked for support, revoke the access now.',
    },
    esign_declined: {
      subject: '{signer} declined to sign "{document}"',
      body: [
        '{signer} declined to sign "{document}". The request is closed: the other parties can no longer sign it.',
        'Reason given: {reason}',
      ],
      action: { label: 'Open the request', urlVar: 'url' },
    },
  },
  it: {
    magic_link: {
      subject: 'Il tuo link di accesso',
      body: ['Usa il pulsante qui sotto per accedere. Il link vale una sola volta e scade tra {minutes} minuti.'],
      action: { label: 'Accedi', urlVar: 'url' },
      footer: 'Se non hai richiesto tu questo link, ignora questa email.',
    },
    email_code: {
      subject: 'Il tuo codice di verifica: {code}',
      body: ['Ecco il tuo codice di verifica. Scade tra {minutes} minuti.'],
      highlightVar: 'code',
      footer: 'Non condividere mai questo codice. Non te lo chiederemo mai.',
    },
    password_reset: {
      subject: 'Reimposta la password',
      body: ["È stato chiesto il reset della password del tuo account. Il link scade dopo 1 ora e vale una sola volta."],
      action: { label: 'Scegli una nuova password', urlVar: 'url' },
      footer: 'Se non sei stato tu, ignora questa email: la password resta invariata.',
    },
    password_changed: {
      subject: 'La tua password è stata cambiata',
      body: ['La password del tuo account è appena stata cambiata e tutte le altre sessioni sono state chiuse.'],
      footer: securityFooterIt,
    },
    new_device: {
      subject: 'Nuovo accesso al tuo account',
      body: ['Abbiamo rilevato un nuovo accesso: {device}, {location}, alle {time}.'],
      footer: securityFooterIt,
    },
    mfa_changed: {
      subject: 'Verifica in due passaggi aggiornata',
      body: ['Le impostazioni della verifica in due passaggi sono cambiate (metodo: {method}).'],
      footer: securityFooterIt,
    },
    mfa_reset_scheduled: {
      subject: 'Il secondo fattore verrà rimosso il {until}',
      body: [
        'Qualcuno ha confermato, con un codice inviato a questo indirizzo, di aver perso il secondo fattore del tuo account.',
        "Il {until} l'app di autenticazione e i codici di recupero verranno rimossi, tutte le sessioni verranno chiuse e al prossimo accesso configurerai un nuovo secondo fattore.",
        "Se non sei stato tu, annulla subito. Anche un accesso con l'app di autenticazione o con un codice di recupero annulla la richiesta.",
      ],
      action: { label: 'Annulla la richiesta', urlVar: 'cancelUrl' },
      footer: 'Se non sei stato tu, cambia anche la password: chi ha fatto la richiesta legge questa casella.',
    },
    mfa_reset_cancelled: {
      subject: 'Recupero del secondo fattore annullato',
      body: ['La richiesta di rimuovere il secondo fattore del tuo account è stata annullata. Non cambia nulla.'],
      footer: securityFooterIt,
    },
    mfa_reset_done: {
      subject: 'Il secondo fattore è stato rimosso',
      body: [
        'Come richiesto 24 ore fa, il secondo fattore e i codici di recupero del tuo account sono stati rimossi e tutte le sessioni sono state chiuse.',
        'Al prossimo accesso configurerai un nuovo secondo fattore e riceverai nuovi codici di recupero.',
      ],
      footer: securityFooterIt,
    },
    otp_failed: {
      subject: 'Tentativo di accesso fallito',
      body: [
        "Un accesso al tuo account è stato annullato dopo 3 codici di verifica errati ({device}, {time}).",
        'La password era corretta: valuta di cambiarla.',
      ],
      footer: securityFooterIt,
    },
    account_locked: {
      subject: 'Il tuo account è temporaneamente bloccato',
      body: ['Dopo ripetute verifiche fallite il tuo account è bloccato fino alle {until}.'],
      footer: securityFooterIt,
    },
    invite: {
      subject: '{inviter} ti ha invitato in {tenant}',
      body: ["{inviter} ti ha invitato in {tenant} con il ruolo {role}. L'invito è valido {days} giorni."],
      action: { label: 'Accetta invito', urlVar: 'url' },
    },
    role_changed: {
      subject: 'Il tuo ruolo in {tenant} è cambiato',
      body: ['Il tuo ruolo in {tenant} ora è {role}.'],
    },
    email_change_verify: {
      subject: 'Conferma il nuovo indirizzo email',
      body: ["Conferma questo indirizzo per usarlo come email di accesso. Il link scade dopo 1 ora."],
      action: { label: 'Conferma email', urlVar: 'url' },
    },
    email_changed: {
      subject: "L'email di accesso è stata cambiata",
      body: ["L'email di accesso del tuo account è stata cambiata in {newEmail}."],
      footer: securityFooterIt,
    },
    support_access_started: {
      subject: 'Il supporto sta accedendo a {tenant}',
      body: [
        "{staff} del supporto amabledata è appena entrato in {tenant} con l'accesso assistito che hai concesso.",
        "L'accesso termina al più tardi alle {until}. Puoi revocarlo in qualsiasi momento dalla pagina Supporto.",
      ],
      footer: "Se nessuno del tuo team ha chiesto supporto, revoca subito l'accesso.",
    },
    esign_declined: {
      subject: '{signer} ha rifiutato di firmare "{document}"',
      body: [
        '{signer} ha rifiutato di firmare "{document}". La richiesta è chiusa: le altre parti non possono più firmarla.',
        'Motivo indicato: {reason}',
      ],
      action: { label: 'Apri la richiesta', urlVar: 'url' },
    },
  },
  es: {
    magic_link: {
      subject: 'Tu enlace de acceso',
      body: ['Usa el botón de abajo para iniciar sesión. El enlace sirve una sola vez y caduca en {minutes} minutos.'],
      action: { label: 'Iniciar sesión', urlVar: 'url' },
      footer: 'Si no solicitaste este enlace, puedes ignorar este correo.',
    },
    email_code: {
      subject: 'Tu código de verificación: {code}',
      body: ['Este es tu código de verificación. Caduca en {minutes} minutos.'],
      highlightVar: 'code',
      footer: 'No compartas nunca este código. Nosotros nunca te lo pediremos.',
    },
    password_reset: {
      subject: 'Restablece tu contraseña',
      body: ['Alguien pidió restablecer la contraseña de tu cuenta. El enlace caduca en 1 hora y sirve una sola vez.'],
      action: { label: 'Elegir una contraseña nueva', urlVar: 'url' },
      footer: 'Si no fuiste tú, ignora este correo: tu contraseña sigue siendo la misma.',
    },
    password_changed: {
      subject: 'Tu contraseña ha cambiado',
      body: ['La contraseña de tu cuenta se acaba de cambiar y se cerraron todas las demás sesiones.'],
      footer: securityFooterEs,
    },
    new_device: {
      subject: 'Nuevo inicio de sesión en tu cuenta',
      body: ['Detectamos un nuevo inicio de sesión: {device}, {location}, {time}.'],
      footer: securityFooterEs,
    },
    mfa_changed: {
      subject: 'Verificación en dos pasos actualizada',
      body: ['La configuración de tu verificación en dos pasos ha cambiado (método: {method}).'],
      footer: securityFooterEs,
    },
    mfa_reset_scheduled: {
      subject: 'Tu segundo factor se eliminará el {until}',
      body: [
        'Alguien confirmó, con un código enviado a esta dirección, que se perdió el segundo factor de tu cuenta.',
        'El {until} se eliminarán la app de autenticación y los códigos de recuperación, se cerrarán todas las sesiones y en el siguiente inicio de sesión se configurará un nuevo segundo factor.',
        'Si no fuiste tú, cancela ahora. La solicitud también se cancela si inicias sesión con tu app de autenticación o con un código de recuperación.',
      ],
      action: { label: 'Cancelar la solicitud', urlVar: 'cancelUrl' },
      footer: 'Si no fuiste tú, cambia también tu contraseña: quien hizo la solicitud puede leer este buzón.',
    },
    mfa_reset_cancelled: {
      subject: 'Recuperación del segundo factor cancelada',
      body: ['Se canceló la solicitud para eliminar el segundo factor de tu cuenta. No cambia nada.'],
      footer: securityFooterEs,
    },
    mfa_reset_done: {
      subject: 'Tu segundo factor se ha eliminado',
      body: [
        'Como se solicitó hace 24 horas, se eliminaron el segundo factor y los códigos de recuperación de tu cuenta y se cerraron todas las sesiones.',
        'En el siguiente inicio de sesión configurarás un nuevo segundo factor y recibirás nuevos códigos de recuperación.',
      ],
      footer: securityFooterEs,
    },
    otp_failed: {
      subject: 'Intento de inicio de sesión fallido',
      body: [
        'Se canceló un inicio de sesión en tu cuenta después de 3 códigos de verificación incorrectos ({device}, {time}).',
        'La contraseña era correcta: te recomendamos cambiarla.',
      ],
      footer: securityFooterEs,
    },
    account_locked: {
      subject: 'Tu cuenta está bloqueada temporalmente',
      body: ['Después de varias verificaciones fallidas, tu cuenta está bloqueada hasta el {until}.'],
      footer: securityFooterEs,
    },
    invite: {
      subject: '{inviter} te invitó a {tenant}',
      body: ['{inviter} te invitó a unirte a {tenant} con el rol {role}. La invitación es válida durante {days} días.'],
      action: { label: 'Aceptar invitación', urlVar: 'url' },
    },
    role_changed: {
      subject: 'Tu rol en {tenant} ha cambiado',
      body: ['Tu rol en {tenant} ahora es {role}.'],
    },
    email_change_verify: {
      subject: 'Confirma tu nuevo correo electrónico',
      body: ['Confirma esta dirección para usarla como correo de inicio de sesión de tu cuenta. El enlace caduca en 1 hora.'],
      action: { label: 'Confirmar correo', urlVar: 'url' },
    },
    email_changed: {
      subject: 'Tu correo de inicio de sesión ha cambiado',
      body: ['El correo de inicio de sesión de tu cuenta ahora es {newEmail}.'],
      footer: securityFooterEs,
    },
    support_access_started: {
      subject: 'El soporte está accediendo a {tenant}',
      body: [
        '{staff}, del soporte de amabledata, acaba de entrar en {tenant} con el acceso asistido que concediste.',
        'El acceso termina a más tardar el {until}. Puedes revocarlo en cualquier momento desde la página Soporte.',
      ],
      footer: 'Si nadie de tu equipo pidió soporte, revoca el acceso ahora.',
    },
    esign_declined: {
      subject: '{signer} rechazó firmar "{document}"',
      body: [
        '{signer} rechazó firmar "{document}". La solicitud está cerrada: las demás partes ya no pueden firmarla.',
        'Motivo indicado: {reason}',
      ],
      action: { label: 'Abrir la solicitud', urlVar: 'url' },
    },
  },
};

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

export function renderSystemEmail<K extends SystemEmailKind>(
  kind: K,
  locale: Locale,
  vars: SystemEmailVars[K],
  options: { logoUrl?: string } = {},
): RenderedEmail {
  const copy = templates[locale][kind];
  const values: Record<string, string | number> =
    kind === 'mfa_changed'
      ? { method: mfaMethods[locale][(vars as SystemEmailVars['mfa_changed']).method] }
      : (vars as Record<string, string | number>);
  const subject = fill(copy.subject, values);
  const blocks: EmailBlock[] = copy.body.map((p) => ({ type: 'paragraph', text: fill(p, values) }));
  if (copy.highlightVar !== undefined) blocks.push({ type: 'code', value: String(values[copy.highlightVar] ?? '') });
  if (copy.action !== undefined) {
    blocks.push({ type: 'action', label: copy.action.label, url: String(values[copy.action.urlVar] ?? '') });
  }
  const { html, text } = renderEmailLayout({
    lang: locale,
    title: subject,
    preheader: fill(copy.body[0] ?? '', values),
    blocks,
    ...(copy.footer === undefined ? {} : { footer: copy.footer }),
    ...(options.logoUrl === undefined ? {} : { logoUrl: options.logoUrl }),
  });
  return { subject, html, text };
}
