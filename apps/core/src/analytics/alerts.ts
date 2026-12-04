import { signWebhook, WEBHOOK_SIGNATURE_HEADER } from '@amable/auth';
import type { SystemEmailProvider } from '@amable/core';
import { renderEmailLayout } from '@amable/i18n';
import { interpolate, type Locale } from '@amable/i18n/locale';
import type { AlertDelivery } from './sync';

/**
 * Goal alert delivery: an email to the configured recipients that are members
 * of the tenant (team notification, sent through the installation's system
 * email provider), and a signed webhook (`Amable-Signature: t=…,v1=…`, HMAC-SHA256
 * of `<t>.<body>` with the alert's secret; same scheme as every outgoing webhook).
 */

export interface AlertTransport {
  email: SystemEmailProvider;
  /** Emails of the tenant's members (lowercase): recipients outside it are dropped. */
  memberEmails(tenantId: string): Promise<ReadonlySet<string>>;
  /** Language of the workspace; must not throw. */
  locale(tenantId: string): Promise<Locale>;
  /** POSTs the webhook (SSRF-safe in production); resolves with the HTTP status. */
  post(url: string, body: string, headers: Record<string, string>): Promise<number>;
  now(): number;
  /** Public origin of the app, for links in the email. */
  appOrigin: string;
}

interface AlertCopy {
  subject: string;
  title: string;
  once: string;
  many: string;
  testSubject: string;
  testTitle: string;
  testBody: string;
  first: string;
  last: string;
  open: string;
}

const COPY: Record<Locale, AlertCopy> = {
  en: {
    subject: '[amabledata] {goal} on {site}',
    title: '{goal} on {site}',
    once: 'Goal "{goal}" was completed {count} time on {site} (alert "{alert}").',
    many: 'Goal "{goal}" was completed {count} times on {site} (alert "{alert}").',
    testSubject: '[amabledata] Test: {alert}',
    testTitle: 'Test alert: {alert}',
    testBody: 'Test alert "{alert}" for goal "{goal}" on {site}.',
    first: 'First',
    last: 'Last',
    open: 'Open amabledata',
  },
  it: {
    subject: '[amabledata] {goal} su {site}',
    title: '{goal} su {site}',
    once: 'L\'obiettivo "{goal}" è stato completato {count} volta su {site} (avviso "{alert}").',
    many: 'L\'obiettivo "{goal}" è stato completato {count} volte su {site} (avviso "{alert}").',
    testSubject: '[amabledata] Prova: {alert}',
    testTitle: 'Avviso di prova: {alert}',
    testBody: 'Avviso di prova "{alert}" per l\'obiettivo "{goal}" su {site}.',
    first: 'Prima volta',
    last: 'Ultima volta',
    open: 'Apri amabledata',
  },
  es: {
    subject: '[amabledata] {goal} en {site}',
    title: '{goal} en {site}',
    once: 'El objetivo "{goal}" se completó {count} vez en {site} (alerta "{alert}").',
    many: 'El objetivo "{goal}" se completó {count} veces en {site} (alerta "{alert}").',
    testSubject: '[amabledata] Prueba: {alert}',
    testTitle: 'Alerta de prueba: {alert}',
    testBody: 'Alerta de prueba "{alert}" para el objetivo "{goal}" en {site}.',
    first: 'Primera vez',
    last: 'Última vez',
    open: 'Abrir amabledata',
  },
};

function alertEmail(d: AlertDelivery, to: string, appOrigin: string, locale: Locale): {
  to: string;
  subject: string;
  text: string;
  html: string;
  locale: string;
} {
  const { payload, site, alert } = d;
  const copy = COPY[locale];
  const vars = { alert: alert.name, goal: payload.goal, site: site.name, count: payload.count };
  const what = payload.test ? copy.testBody : payload.count === 1 ? copy.once : copy.many;
  const origin = appOrigin.replace(/\/+$/, '');
  const { html, text } = renderEmailLayout({
    lang: locale,
    title: interpolate(payload.test ? copy.testTitle : copy.title, vars),
    blocks: [
      { type: 'paragraph', text: interpolate(what, vars) },
      { type: 'details', rows: [[copy.first, payload.first_at], [copy.last, payload.last_at]] },
      { type: 'action', label: copy.open, url: `${origin}/` },
    ],
    logoUrl: `${origin}/brand/logo.png`,
  });
  return {
    to,
    subject: interpolate(payload.test ? copy.testSubject : copy.subject, vars),
    text,
    html,
    locale,
  };
}

export async function deliverAlert(
  t: AlertTransport,
  d: AlertDelivery,
): Promise<Array<{ channel: 'email' | 'webhook'; ok: boolean }>> {
  const results: Array<{ channel: 'email' | 'webhook'; ok: boolean }> = [];
  if (d.alert.emailRecipients.length > 0) {
    const members = await t.memberEmails(d.tenantId);
    const recipients = d.alert.emailRecipients.filter((e) => members.has(e.toLowerCase()));
    let ok = recipients.length > 0;
    const locale = await t.locale(d.tenantId);
    for (const to of recipients) {
      try {
        await t.email.send(alertEmail(d, to, t.appOrigin, locale));
      } catch {
        ok = false;
      }
    }
    results.push({ channel: 'email', ok });
  }
  if (d.alert.webhookUrl !== null && d.alert.webhookSecret !== null) {
    const body = JSON.stringify(d.payload);
    let ok = false;
    try {
      const status = await t.post(d.alert.webhookUrl, body, {
        'content-type': 'application/json',
        [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(d.alert.webhookSecret, body, t.now()),
        'user-agent': 'amabledata-webhooks/1',
      });
      ok = status >= 200 && status < 300;
    } catch {
      ok = false;
    }
    results.push({ channel: 'webhook', ok });
  }
  return results;
}
