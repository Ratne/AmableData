import type { EsignEvent } from '@amable/api-types';
import { renderEmail, type TiptapDocument } from '@amable/email-render';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { signingDay } from '../../src/esign/fields';
import { esignEmail } from '../../src/esign/messages';
import type { RequestRow, SignerRow } from '../../src/esign/model';
import { certificateLocale, sealDocument } from '../../src/esign/pdf';
import { PNG_BYTES, samplePdf } from './helpers';

const consent = (locale: string): EsignEvent => ({
  id: `e_${locale}_${String(Math.random())}`,
  signer_id: 's1',
  type: 'consent_given',
  actor: { type: 'signer', id: 's1' },
  ip: null,
  user_agent: null,
  country: null,
  meta: { locale },
  occurred_at: '2026-10-15T12:00:00.000Z',
});

describe('certificate language', () => {
  const request = (locale: string) => ({ locale }) as RequestRow;

  it('uses the request language, or the one the signers saw with auto', () => {
    expect(certificateLocale(request('it'), [consent('en')])).toBe('it');
    expect(certificateLocale(request('auto'), [consent('it')])).toBe('it');
    expect(certificateLocale(request('auto'), [consent('it'), consent('en'), consent('en')])).toBe(
      'en',
    );
    expect(certificateLocale(request('auto'), [consent('it'), consent('en')])).toBe('it');
    expect(certificateLocale(request('auto'), [])).toBe('en');
  });
});

/** Every text drawn on the pages, one line per `drawText`. */
async function pdfText(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().flatMap((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
    return streams.flatMap((stream) => {
      if (!(stream instanceof PDFRawStream)) return [];
      const source = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
      return [...source.matchAll(/<([0-9A-F]+)> Tj/g)].map((m) => Buffer.from(m[1] ?? '', 'hex').toString('latin1'));
    });
  });
}

describe('words printed on the certificate', () => {
  const seal = async (locale: string, method: string) => {
    const event = (type: EsignEvent['type'], actor: string, meta: Record<string, unknown> = {}): EsignEvent => ({
      ...consent(locale),
      id: `${type}_${actor}`,
      type,
      signer_id: actor === 'signer' ? 's1' : null,
      actor: { type: actor, id: null },
      meta,
    });
    const events = [
      event('created', 'user'),
      event('sent', 'api_key'),
      event('voided', 'app'),
      event('signed', 'signer', { platform: 'iPhone', screen: '390x844', pixel_ratio: 3, touch_points: 5 }),
      event('completed', 'system'),
    ];
    const before = structuredClone(events);
    const field = { id: 'f1', party_id: 'p1', type: 'signature', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
    const image = { key: 'k', sha256: 'abc', content_type: 'image/png', method };
    const text = await pdfText(
      await sealDocument({
        request: {
          id: 'r1',
          name: 'Contrato',
          locale,
          fields: JSON.stringify([field]),
          parties: JSON.stringify([{ id: 'p1', name: 'Cliente' }]),
          source_sha256: 'def',
          created_at: 0,
          completed_at: 0,
        } as RequestRow,
        signers: [
          {
            id: 's1',
            party_id: 'p1',
            party_name: 'Cliente',
            email: 'a@example.com',
            name: 'Ada',
            status: 'completed',
            field_values: JSON.stringify({ f1: image }),
            otp_verified_at: null,
            completed_at: 0,
          } as SignerRow,
        ],
        events,
        tenant: null,
        source: await samplePdf(1),
        loadImage: () => Promise.resolve(PNG_BYTES),
        now: 0,
      }),
    );
    // The audit data itself stays as recorded.
    expect(events).toEqual(before);
    return text;
  };

  it.each([
    ['es', ['Usuario', 'Clave API', 'App', 'Sistema'], 'iPhone, pantalla 390x844, @3x, táctil', ['dibujada', 'escrita', 'imagen subida']],
    ['it', ['Utente', 'Chiave API', 'App', 'Sistema'], 'iPhone, schermo 390x844, @3x, touch', ['disegnata', 'scritta', 'immagine caricata']],
    ['en', ['user', 'api_key', 'app', 'system'], 'iPhone, screen 390x844, @3x, touch', ['drawn', 'typed', 'upload']],
    ['auto', ['user', 'api_key', 'app', 'system'], 'iPhone, screen 390x844, @3x, touch', ['drawn', 'typed', 'upload']],
  ])('follow its language (%s)', async (locale, actors, device, methods) => {
    for (const [i, method] of ['drawn', 'typed', 'upload'].entries()) {
      const text = await seal(locale, method);
      expect(text).toContain(`SHA-256 abc (${methods[i] ?? ''})`);
      expect(text).toContain(device);
      expect(text).toEqual(expect.arrayContaining(actors));
    }
  });

  it('prints a method it does not know as recorded', async () => {
    expect(await seal('es', 'stamp')).toContain('SHA-256 abc (stamp)');
  });
});

describe('deadline in signer emails', () => {
  // 23:30 UTC on 31 October: already 1 November in Rome.
  const expiresAt = Date.UTC(2026, 9, 31, 23, 30);
  const mail = (timeZone: string | null) =>
    esignEmail({
      id: 'm1',
      tenantId: 't1',
      senderName: 'Acme',
      tenantTimeZone: 'America/New_York',
      kind: 'invite',
      mail: {
        contactId: 'c1',
        email: 'a@example.com',
        partyName: 'Cliente',
        requestName: 'Contratto',
        requestId: 'r1',
        message: '',
        subject: '',
        locale: 'it',
        expiresAt,
        timeZone,
      },
      url: 'https://sign.example/x',
      now: Date.UTC(2026, 9, 15),
    });
  const text = (timeZone: string | null) => JSON.stringify(mail(timeZone).content.body);

  it('is shown in the signer’s time zone, else the workspace’s, with the hour', () => {
    expect(text('Europe/Rome')).toMatch(/1 novembre 2026.*00:30/);
    expect(text(null)).toMatch(/31 ottobre 2026.*19:30/);
    expect(text('Not/AZone')).toMatch(/31 ottobre 2026.*23:30/);
  });
});

describe('signer email text', () => {
  const invite = (locale: 'it' | 'en', message: string, firstName: string | null) =>
    esignEmail({
      id: 'm1',
      tenantId: 't1',
      senderName: 'Acme',
      kind: 'invite',
      mail: {
        contactId: 'c1',
        email: 'a@example.com',
        partyName: 'Cliente',
        requestName: 'Contratto',
        requestId: 'r1',
        message,
        subject: '',
        locale,
        expiresAt: null,
        firstName,
      },
      url: 'https://sign.example/x',
      now: Date.UTC(2026, 9, 15),
    });
  const rendered = async (locale: 'it' | 'en', firstName: string | null, message = '') =>
    (
      await renderEmail(invite(locale, message, firstName).content.body as unknown as TiptapDocument, {
        contact: { first_name: firstName },
      }, { requireUnsubscribe: false })
    ).text;

  it('greets without a dangling space when the contact has no first name', async () => {
    expect(await rendered('it', null)).toMatch(/^Ciao,/);
    expect(await rendered('it', 'Rita')).toMatch(/^Ciao Rita,/);
    expect(await rendered('en', null)).toMatch(/^Hi there,/);
  });

  it('fills esign variables written in the custom message', async () => {
    const text = await rendered('en', 'Rita', 'Please sign {{ esign.document }} as {{ esign.party }}.');
    expect(text).toContain('Please sign Contratto as Cliente.');
  });
});

describe('signing date', () => {
  // 23:30 UTC on 31 October: already 1 November in Rome.
  const now = Date.UTC(2026, 9, 31, 23, 30);
  it('is the day the signer’s browser showed, else UTC', () => {
    expect(signingDay(now, 'Europe/Rome')).toBe('2026-11-01');
    expect(signingDay(now, 'America/New_York')).toBe('2026-10-31');
    expect(signingDay(now, undefined)).toBe('2026-10-31');
    expect(signingDay(now, 'Not/AZone')).toBe('2026-10-31');
  });
});
