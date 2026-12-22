import fattureInCloudManifest from '../../../../examples/apps/fattureincloud/manifest.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import { overrideAuthServices } from '../../src/auth/services';
import { tenantOp } from '../../src/apps/tenant';
import {
  beginFattureInCloudPrivatePdfErasure,
  eraseContactEverywhere,
  sweepFattureInCloudPrivatePdfErasure,
} from '../../src/apps/privacy';
import type { Env } from '../../src/env';
import { createAppsHarness, resetAppsHarness } from './helpers';
import { installApp } from './oauth-helpers';

function erasureEnv(keys: string[], deleted: string[][], events: string[] = []): Env {
  return {
    TENANT_DB: {
      idFromName: (name: string) => name,
      get: () => ({
        crm: async (op: string) => {
          if (op === 'fic.privacy.beginPdfErasure') {
            return { ok: true, value: { keys, generation: 1 } };
          }
          if (op === 'fic.privacy.preparePdfErasure') {
            events.push('prepare');
            return { ok: true, value: { keys: [] } };
          }
          if (op === 'contacts.erase') {
            events.push('erase');
            return { ok: true, value: { contact_id: 'contact-1' } };
          }
          return { ok: false, error: { code: 'bad_request', message: `unexpected op ${op}` } };
        },
      }),
    },
    FILES: {
      delete: async (values: string | string[]) => {
        deleted.push(typeof values === 'string' ? [values] : values);
        events.push('delete');
      },
    },
  } as unknown as Env;
}

describe('Fatture in Cloud private PDF erasure', () => {
  it('deletes a PDF attached while the first R2 deletion is in flight', async () => {
    const firstKey = 'tenants/t_acme/fattureincloud/invoice/private.pdf';
    const lateKey = 'tenants/t_acme/fattureincloud/credit-note/private.pdf';
    const present = new Set([firstKey]);
    const deleted: string[][] = [];
    const events: string[] = [];
    let injected = false;
    const tenantStub = {
      crm: async (op: string, _actor: unknown, input: unknown) => {
        if (op === 'fic.privacy.beginPdfErasure' || op === 'fic.privacy.preparePdfErasure') {
          events.push(op);
          if (op === 'fic.privacy.preparePdfErasure') {
            expect(input).toEqual({ contactId: 'contact-1', generation: 7 });
          }
          return { ok: true, value: { keys: [...present], generation: 7 } };
        }
        if (op === 'contacts.erase') {
          expect(input).toEqual({ contactId: 'contact-1', pdfErasureGeneration: 7 });
          events.push(op);
          return { ok: true, value: { contact_id: 'contact-1' } };
        }
        if (op === 'sales.recordings.contactKeys') return { ok: true, value: [] };
        return { ok: false, error: { code: 'bad_request', message: `unexpected op ${op}` } };
      },
      archive: async () => ({ ok: true, value: [] }),
    };
    const env = {
      TENANT_DB: { idFromName: (name: string) => name, get: () => tenantStub },
      DB: {
        prepare: () => ({
          bind: () => ({ all: async () => ({ results: [] }) }),
        }),
      },
      FILES: {
        delete: async (values: string | string[]) => {
          const batch = typeof values === 'string' ? [values] : values;
          deleted.push(batch);
          events.push(`delete:${batch.join(',')}`);
          for (const key of batch) present.delete(key);
          if (!injected) {
            injected = true;
            present.add(lateKey);
          }
        },
      },
    } as unknown as Env;

    await eraseContactEverywhere(env, 't_acme', 'contact-1', 123);

    expect(deleted).toEqual([[firstKey], [lateKey]]);
    expect(events.indexOf('fic.privacy.preparePdfErasure')).toBeLessThan(
      events.indexOf('contacts.erase'),
    );
    expect(events).toContain(`delete:${lateKey}`);
  });

  it('does not erase CRM identity when the recovery R2 sweep fails', async () => {
    const firstKey = 'tenants/t_acme/fattureincloud/invoice/private.pdf';
    const lateKey = 'tenants/t_acme/fattureincloud/credit-note/private.pdf';
    const events: string[] = [];
    const env = {
      TENANT_DB: {
        idFromName: (name: string) => name,
        get: () => ({
          archive: async () => ({ ok: true, value: [] }),
          crm: async (op: string) => {
            if (op === 'fic.privacy.beginPdfErasure') {
              events.push('begin');
              return { ok: true, value: { keys: [firstKey], generation: 4 } };
            }
            if (op === 'fic.privacy.preparePdfErasure') {
              events.push('prepare');
              return { ok: true, value: { keys: [lateKey] } };
            }
            if (op === 'contacts.erase') {
              events.push('erase');
              return { ok: true, value: { contact_id: 'contact-1' } };
            }
            return { ok: false, error: { code: 'bad_request', message: `unexpected op ${op}` } };
          },
        }),
      },
      DB: {
        prepare: () => ({
          bind: () => ({ all: async () => ({ results: [] }) }),
        }),
      },
      FILES: {
        delete: async (values: string | string[]) => {
          const batch = typeof values === 'string' ? [values] : values;
          events.push(`delete:${batch.join(',')}`);
          if (batch.includes(lateKey)) throw new Error('R2 unavailable');
        },
      },
    } as unknown as Env;

    await expect(eraseContactEverywhere(env, 't_acme', 'contact-1', 123)).rejects.toThrow(
      'R2 unavailable',
    );
    expect(events).toEqual(['begin', `delete:${firstKey}`, 'prepare', `delete:${lateKey}`]);
  });

  it('deletes only tenant-scoped keys in R2 batches', async () => {
    const keys = Array.from(
      { length: 1001 },
      (_, index) => `tenants/t_acme/fattureincloud/document-${index}/private.pdf`,
    );
    const deleted: string[][] = [];
    const env = erasureEnv(keys, deleted);

    const generation = await beginFattureInCloudPrivatePdfErasure(env, 't_acme', 'contact-1');
    await sweepFattureInCloudPrivatePdfErasure(env, 't_acme', 'contact-1', generation);

    expect(deleted.map((batch) => batch.length)).toEqual([1000, 1]);
    expect(deleted.flat()).toEqual(keys);
  });

  it('rejects a key outside the tenant prefix without deleting any object', async () => {
    const deleted: string[][] = [];

    await expect(
      beginFattureInCloudPrivatePdfErasure(
        erasureEnv(['tenants/t_other/fattureincloud/document/private.pdf'], deleted),
        't_acme',
        'contact-1',
      ),
    ).rejects.toThrow('escaped its tenant prefix');
    expect(deleted).toEqual([]);
  });

  it('deletes reserved keys before tenant erasure closes the PDF fence', async () => {
    const deleted: string[][] = [];
    const events: string[] = [];
    const env = erasureEnv(['tenants/t_acme/fattureincloud/document/private.pdf'], deleted, events);
    const generation = await beginFattureInCloudPrivatePdfErasure(env, 't_acme', 'contact-1');
    await sweepFattureInCloudPrivatePdfErasure(env, 't_acme', 'contact-1', generation);
    await tenantOp(env, 't_acme', 'contacts.erase', {
      contactId: 'contact-1',
      pdfErasureGeneration: generation,
    });

    expect(deleted).toEqual([['tenants/t_acme/fattureincloud/document/private.pdf']]);
    expect(events).toEqual(['delete', 'prepare', 'erase']);
  });

  it('notifies the installed FIC app once after the CRM erases a contact', async () => {
    const h = await createAppsHarness();
    try {
      await installApp(h, {
        id: fattureInCloudManifest.id,
        name: 'Fatture in Cloud',
        privacy: fattureInCloudManifest.privacy,
      });
      expect(fattureInCloudManifest.privacy.erasure_endpoint).toBe('/privacy/erasure');
      const contact = await tenantOp<{ id: string }>(h.env, 't_acme', 'contacts.create', {
        given_name: 'Ada',
        emails: [{ email: 'ada@example.com' }],
      });

      const result = await eraseContactEverywhere(h.env, 't_acme', contact.id, h.clock.now);

      expect(result.apps).toEqual(['fattureincloud']);
      expect(h.calls.filter((call) => call.url.endsWith('/privacy/erasure'))).toHaveLength(1);
      expect(
        await tenantOp(h.env, 't_acme', 'apps.privacy.facts', { contactId: contact.id }),
      ).toMatchObject({ emails: [], phones: [] });
    } finally {
      resetAppsHarness();
      overrideAuthServices(null);
    }
  });
});
