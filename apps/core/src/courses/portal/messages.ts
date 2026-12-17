import type { EmailSendRequest } from '@amable/core';
import type { Locale } from '@amable/i18n/locale';
import { textToDoc } from '../../booking/messages';

/**
 * Student portal emails (magic link, password changed) as inline
 * transactional `EmailSendRequest`s with purpose `portal`: the pipeline sends
 * them only to `toEmail` (the account address) and never rewrites their
 * links nor adds the open pixel, so the login token is stored nowhere.
 * `{{ portal.* }}` variables are filled here; nothing else is Liquid.
 */

export type PortalMailKind = 'link' | 'password_changed';

const DEFAULTS: Record<Locale, Record<PortalMailKind, { subject: string; body: string }>> = {
  en: {
    link: {
      subject: 'Your link to sign in to {{ portal.name }}',
      body: 'Hi{{ portal.greeting_name }},\n\nopen this link to sign in to {{ portal.name }}: {{ portal.url }}\n\nThe link works once and expires in {{ portal.minutes }} minutes. If you did not ask for it, ignore this email.',
    },
    password_changed: {
      subject: 'Your {{ portal.name }} password was updated',
      body: 'Hi{{ portal.greeting_name }},\n\nthe password you use to sign in to {{ portal.name }} was updated, and your other devices were signed out.\n\nIf you did not make this change, sign in with a link from the sign-in page and change the password, or write to us.',
    },
  },
  it: {
    link: {
      subject: 'Il tuo link per accedere a {{ portal.name }}',
      body: 'Ciao{{ portal.greeting_name }},\n\napri questo link per accedere a {{ portal.name }}: {{ portal.url }}\n\nIl link vale una sola volta e scade tra {{ portal.minutes }} minuti. Se non l’hai richiesto, ignora questa email.',
    },
    password_changed: {
      subject: 'La password di {{ portal.name }} è stata aggiornata',
      body: 'Ciao{{ portal.greeting_name }},\n\nla password con cui accedi a {{ portal.name }} è stata aggiornata e gli altri dispositivi sono stati disconnessi.\n\nSe non hai fatto tu questa modifica, accedi con un link dalla pagina di accesso e cambia la password, oppure scrivici.',
    },
  },
  es: {
    link: {
      subject: 'Tu enlace para entrar en {{ portal.name }}',
      body: 'Hola{{ portal.greeting_name }},\n\nabre este enlace para entrar en {{ portal.name }}: {{ portal.url }}\n\nEl enlace solo sirve una vez y caduca en {{ portal.minutes }} minutos. Si no lo solicitaste, ignora este correo.',
    },
    password_changed: {
      subject: 'Se actualizó tu contraseña de {{ portal.name }}',
      body: 'Hola{{ portal.greeting_name }},\n\nse actualizó la contraseña con la que entras en {{ portal.name }} y se cerró la sesión en tus otros dispositivos.\n\nSi no hiciste este cambio, entra con un enlace desde la página de acceso y cambia la contraseña, o escríbenos.',
    },
  },
};

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(
    /\{\{\s*portal\.([a-z_]+)\s*\}\}/g,
    (_match, key: string) => values[key] ?? '',
  );
}

/** Braces and percent signs would turn names into Liquid once the body reaches the email pipeline. */
const plain = (text: string) => text.replace(/[{}%]/g, '');

export function portalEmail(input: {
  kind: PortalMailKind;
  id: string;
  tenantId: string;
  contactId: string;
  /** The account address: the only recipient. */
  email: string;
  locale: Locale;
  /** Portal title, else the workspace name. */
  portalName: string;
  firstName: string | null;
  /** Magic link (kind `link`). */
  url?: string;
  /** Link lifetime in minutes (kind `link`). */
  minutes?: number;
  now: number;
  /** Epoch ms after which the email is useless (the link expiry). */
  notAfter: number | null;
}): EmailSendRequest {
  const template = DEFAULTS[input.locale][input.kind];
  const firstName = input.firstName === null ? '' : plain(input.firstName).trim();
  const values: Record<string, string> = {
    name: plain(input.portalName).trim(),
    url: input.url ?? '',
    minutes: String(input.minutes ?? ''),
    greeting_name: firstName === '' ? '' : ` ${firstName}`,
  };
  return {
    kind: 'email.send',
    version: 1,
    id: input.id,
    tenantId: input.tenantId,
    contactId: input.contactId,
    toEmail: input.email,
    content: {
      templateId: null,
      subject: fill(template.subject, values).slice(0, 300),
      preheader: null,
      body: textToDoc(fill(template.body, values)),
      lang: input.locale,
      fromName: null,
      replyTo: null,
    },
    source: {
      type: 'transactional',
      purpose: 'portal',
      referenceId: input.contactId,
      userId: null,
    },
    requestedAt: new Date(input.now).toISOString(),
    notAfter: input.notAfter === null ? null : new Date(input.notAfter).toISOString(),
  };
}
