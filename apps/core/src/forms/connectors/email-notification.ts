import { emailNotificationConfigSchema, type EmailNotificationConfig } from '@amable/api-types';
import { displayValue } from '@amable/forms';
import { renderEmailLayout } from '@amable/i18n';
import { interpolate, type Locale } from '@amable/i18n/locale';
import { workspaceLocale } from '../../workspace/settings';
import { mergeContext, renderTags, zodConfig } from './merge';
import { failure, type Connector, type ConnectorContext } from './types';

/** Subject saved when the user does not write one: not their text, so it follows the language. */
const DEFAULT_SUBJECT = emailNotificationConfigSchema.shape.subject.parse(undefined);

const COPY: Record<Locale, { subject: string; title: string; submitted: string; yes: string; no: string; open: string }> = {
  en: {
    subject: DEFAULT_SUBJECT,
    title: 'New submission of "{form}"',
    submitted: 'Submitted at {date}',
    yes: 'yes',
    no: 'no',
    open: 'Open in amabledata',
  },
  it: {
    subject: 'Nuova risposta: {{form_name}}',
    title: 'Nuova risposta al form "{form}"',
    submitted: 'Inviata il {date}',
    yes: 'sì',
    no: 'no',
    open: 'Apri in amabledata',
  },
  es: {
    subject: 'Nueva respuesta: {{form_name}}',
    title: 'Nueva respuesta al formulario "{form}"',
    submitted: 'Enviada el {date}',
    yes: 'sí',
    no: 'no',
    open: 'Abrir en amabledata',
  },
};

function notificationEmail(ctx: ConnectorContext<EmailNotificationConfig>, locale: Locale): {
  subject: string;
  text: string;
  html: string;
} {
  const copy = COPY[locale];
  const saved = ctx.connection.config.subject;
  const subject = renderTags(saved === DEFAULT_SUBJECT ? copy.subject : saved, mergeContext(ctx))
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 200);
  const rows = ctx.form.fields
    .filter((f) => !f.sensitive && ctx.submission.values[f.key] !== undefined)
    .map((f) => {
      const value = ctx.submission.values[f.key];
      if (typeof value === 'boolean') return { label: f.label || f.key, value: value ? copy.yes : copy.no };
      return { label: f.label || f.key, value: value === undefined ? '' : displayValue(f, value) };
    });
  const link = ctx.submissionUrl;
  const { text, html } = renderEmailLayout({
    lang: locale,
    title: interpolate(copy.title, { form: ctx.form.name }),
    blocks: [
      { type: 'paragraph', text: interpolate(copy.submitted, { date: ctx.submission.submittedAt }) },
      ...(rows.length === 0 ? [] : [{ type: 'details' as const, rows: rows.map((r) => [r.label, r.value] as const) }]),
      ...(link === null ? [] : [{ type: 'action' as const, label: copy.open, url: link }]),
    ],
    ...(link === null ? {} : { logoUrl: `${new URL(link).origin}/brand/logo.png` }),
  });
  return { subject, text, html };
}

/** Staff notification through the installation's system email provider (console in dev). */
export const emailNotificationConnector: Connector<EmailNotificationConfig> = {
  type: 'email_notification',
  secret: 'none',
  oauthProvider: null,
  available: () => true,
  parseConfig: zodConfig(emailNotificationConfigSchema),
  async run(ctx) {
    const locale = await workspaceLocale(ctx.env, ctx.tenantId);
    const message = notificationEmail(ctx, locale);
    const recipients = ctx.connection.config.recipients;
    const request = `email to ${String(recipients.length)} recipient(s): ${message.subject}`;
    try {
      for (const to of recipients) {
        await ctx.runtime.email.send({ to, subject: message.subject, text: message.text, html: message.html, locale });
      }
      return { status: 'success', retryable: false, statusCode: null, request, response: 'sent' };
    } catch (error) {
      return failure(`send failed: ${error instanceof Error ? error.message : String(error)}`, true, request);
    }
  },
};
