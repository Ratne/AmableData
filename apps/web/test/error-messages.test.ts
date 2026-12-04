// @vitest-environment jsdom
import { t as translate, type MessageKey } from '@amable/i18n';
import { describe, expect, it } from 'vitest';
import { errorMessage as crm } from '../src/features/crm/api/hooks';
import { errorMessage as developers } from '../src/features/developers/api';
import { sendBlockReason, errorMessage as email } from '../src/features/email/api';
import { errorMessage as esign } from '../src/features/esign/api/hooks';
import { errorMessage as landing } from '../src/features/landing/api/hooks';
import { errorMessage as shortlinks } from '../src/features/shortlinks/api/hooks';
import { TenantApiError } from '../src/lib/tenant-api';

const t = (key: MessageKey, vars?: Readonly<Record<string, string | number>>) =>
  translate('es', key, vars);
const failure = (status: number, code: string, detail: string | null = null, path?: string) =>
  new TenantApiError(
    status,
    code,
    detail,
    path === undefined ? [] : [{ path, message: 'already used' }],
  );
const network = new TypeError('Failed to fetch');

describe('texts of failed calls', () => {
  it('never shows the message of a network failure', () => {
    for (const message of [crm, developers, email, esign, landing, shortlinks])
      expect(message(t, network)).toBe('Algo salió mal');
  });

  it('says to wait when there are too many requests', () => {
    expect(crm(t, failure(429, 'rate_limited'))).toBe(
      'Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.',
    );
  });

  it('keeps the detail of a conflict that no code identifies', () => {
    const detail = 'stage still has opportunities';
    expect(crm(t, failure(409, 'conflict', detail))).toBe(detail);
    expect(email(t, failure(409, 'conflict', detail))).toBe(detail);
  });

  it('email: block reasons and common failures, not codes', () => {
    const blocked = failure(409, 'sending_suspended', 'sending is suspended');
    expect(sendBlockReason(t, blocked)).toBe('el envío está suspendido (demasiados rebotes o quejas)');
    expect(email(t, blocked)).toBe(
      'Algo salió mal: el envío está suspendido (demasiados rebotes o quejas)',
    );
    expect(sendBlockReason(t, failure(403, 'forbidden'))).toBeNull();
    expect(email(t, failure(403, 'forbidden'))).toBe(t('crm.error.forbidden'));
    expect(email(t, failure(413, 'payload_too_large', 'email body exceeds 512 KB'))).toBe(
      'Este correo es demasiado grande: acórtalo.',
    );
    expect(email(t, failure(500, 'http_error'))).toBe('Algo salió mal');
  });

  it('developers: a text for the known codes, the provider answer inside a translated one', () => {
    expect(developers(t, failure(409, 'endpoint_disabled', 'enable the endpoint'))).toBe(
      'Activa el endpoint antes de reenviar la entrega.',
    );
    expect(developers(t, failure(422, 'invalid_hostname', 'not a valid hostname'))).toBe(
      t('analytics.domains.error.invalid'),
    );
    expect(developers(t, failure(403, 'step_up_required'))).toBe(
      t('dev.agents.error.step_up_required'),
    );
    expect(developers(t, failure(409, 'not_paused', 'only a paused app can be resumed'))).toBe(
      t('crm.error.conflict'),
    );
    expect(developers(t, failure(502, 'dns_automation_failed', 'Zone is locked'))).toBe(
      'Algo salió mal: Zone is locked',
    );
  });

  it('landing and short links: a value already in use', () => {
    expect(landing(t, failure(409, 'conflict', 'another page already uses /a', 'path'))).toBe(
      'Este valor ya está en uso.',
    );
    expect(shortlinks(t, failure(409, 'conflict', 'the key "a" is already used', 'key'))).toBe(
      'Este alias ya se usa en el dominio.',
    );
  });

  it('esign: a file that is not a PDF', () => {
    expect(esign(t, failure(415, 'unsupported_media_type', 'only PDF documents'))).toBe(
      t('esign.editor.dropNotPdf'),
    );
  });
});
