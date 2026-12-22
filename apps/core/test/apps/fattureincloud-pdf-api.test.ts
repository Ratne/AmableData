import { afterEach, describe, expect, it } from 'vitest';
import { createAppsHarness, resetAppsHarness, type AppsHarness } from './helpers';
import { bearer, installApp } from './oauth-helpers';

afterEach(() => resetAppsHarness());

function etagFor(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `etag-${btoa(binary)}`;
}

describe('Fatture in Cloud private PDF upload', () => {
  it.each([
    {
      label: 'deletes an upload rejected by privacy erasure',
      outcome: { attached: false, erased: true },
      remainsStored: false,
    },
    {
      label: 'keeps an upload whose tenant attachment committed',
      outcome: { attached: true },
      remainsStored: true,
    },
  ])('$label when the first tenant response is lost', async ({ outcome, remainsStored }) => {
    const h: AppsHarness = await createAppsHarness();
    const installed = await installApp(h, {
      id: 'fattureincloud',
      name: 'Fatture in Cloud',
      scopes: ['contacts:read', 'contacts:write', 'orders:read'],
    });
    const stored = new Map<string, { bytes: Uint8Array; etag: string }>();
    const deleted: string[] = [];
    Object.assign(h.env, {
      FILES: {
        async head(key: string) {
          const object = stored.get(key);
          return object === undefined ? null : { key, etag: object.etag };
        },
        async put(
          key: string,
          value: Uint8Array,
          options: {
            onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
          } = {},
        ) {
          const existing = stored.get(key);
          if (
            options.onlyIf?.etagMatches !== undefined &&
            existing?.etag !== options.onlyIf.etagMatches
          ) {
            return null;
          }
          if (options.onlyIf?.etagDoesNotMatch === '*' && existing !== undefined) {
            return null;
          }
          const next = etagFor(value);
          stored.set(key, { bytes: value.slice(), etag: next });
          return { key, etag: next };
        },
        async delete(key: string) {
          deleted.push(key);
          stored.delete(key);
        },
      },
    });

    const namespace = h.env.TENANT_DB;
    const originalGet = namespace.get.bind(namespace);
    let tenantCalls = 0;
    let committed: typeof outcome | null = null;
    const wrapped = Object.create(namespace) as typeof namespace;
    wrapped.get = ((id: Parameters<typeof namespace.get>[0]) => {
      const stub = originalGet(id);
      return new Proxy(stub, {
        get(target, property, receiver) {
          if (property === 'crm') {
            return async (
              op: string,
              actor: Parameters<typeof target.crm>[1],
              input: Parameters<typeof target.crm>[2],
            ) => {
              if (op === 'fic.jobs.pdfReserve') {
                const pdfR2Key = (input as { pdfR2Key: string }).pdfR2Key;
                return { ok: true, value: { key: pdfR2Key, erased: false } };
              }
              if (op === 'fic.jobs.pdfAuthorize') {
                return { ok: true, value: { authorized: true, erased: false } };
              }
              if (op !== 'fic.jobs.pdf') return target.crm(op, actor, input);
              tenantCalls += 1;
              if (tenantCalls === 1) {
                committed = outcome;
                throw new Error('injected lost tenant RPC response');
              }
              return { ok: true, value: committed };
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
    }) as typeof namespace.get;
    h.env.TENANT_DB = wrapped;

    const response = await bearer(
      h,
      'POST',
      '/api/v2/t/acme/apps/fattureincloud/jobs/document-1/pdf',
      installed.access,
      {
        leaseToken: 'lease-1',
        base64_pdf: Buffer.from('%PDF-1.4\nprivate test').toString('base64'),
      },
    );

    expect(response.status).toBe(200);
    expect(tenantCalls).toBe(2);
    expect(stored.size > 0).toBe(remainsStored);
    expect(deleted).toHaveLength(remainsStored ? 0 : 1);
    expect(response.body).toEqual(
      remainsStored ? { attached: true } : { attached: false, erased: true },
    );
  });

  it('does not recreate PDF bytes when erasure removes the R2 upload lock after authorization', async () => {
    const h: AppsHarness = await createAppsHarness();
    const installed = await installApp(h, {
      id: 'fattureincloud',
      name: 'Fatture in Cloud',
      scopes: ['contacts:read', 'contacts:write', 'orders:read'],
    });
    const stored = new Map<string, { bytes: Uint8Array; etag: string }>();
    const deleted: string[] = [];
    let authorizeCalls = 0;
    let pdfUploadAttempts = 0;
    let lockDeletes = 0;
    const lockEtags: string[] = [];
    let recreatedDuringUpload = false;
    Object.assign(h.env, {
      FILES: {
        async head(key: string) {
          const object = stored.get(key);
          return object === undefined ? null : { key, etag: object.etag };
        },
        async put(
          key: string,
          value: Uint8Array,
          options: {
            customMetadata?: Record<string, string>;
            httpMetadata?: { contentType?: string };
            onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
          } = {},
        ) {
          if (options.customMetadata?.fic_upload_lock === '1') {
            const next = etagFor(value);
            lockEtags.push(next);
            stored.set(key, { bytes: value.slice(), etag: next });
            return { key, etag: next };
          }
          if (options.httpMetadata?.contentType === 'application/pdf') {
            pdfUploadAttempts += 1;
            if (!recreatedDuringUpload) {
              recreatedDuringUpload = true;
              expect(stored.has(key)).toBe(true);
              // Model erasure deleting the lock, then let the route create a new lock generation.
              stored.delete(key);
              const recreated = await bearer(
                h,
                'POST',
                '/api/v2/t/acme/apps/fattureincloud/jobs/document-1/pdf',
                installed.access,
                {
                  leaseToken: 'lease-1',
                  base64_pdf: Buffer.from('%PDF-1.4\nprivate test').toString('base64'),
                },
              );
              expect(recreated.status).toBe(200);
              expect(recreated.body).toEqual({ attached: false, erased: true });
              expect(stored.get(key)?.etag).toBe(lockEtags[1]);
            }
          }
          const existing = stored.get(key);
          if (
            options.onlyIf?.etagMatches !== undefined &&
            existing?.etag !== options.onlyIf.etagMatches
          ) {
            return null;
          }
          if (options.onlyIf?.etagDoesNotMatch === '*' && existing !== undefined) {
            return null;
          }
          const next = etagFor(value);
          stored.set(key, { bytes: value.slice(), etag: next });
          return { key, etag: next };
        },
        async delete(key: string) {
          deleted.push(key);
          lockDeletes += 1;
          if (lockDeletes > 1) stored.delete(key);
        },
      },
    });

    const namespace = h.env.TENANT_DB;
    const originalGet = namespace.get.bind(namespace);
    const wrapped = Object.create(namespace) as typeof namespace;
    wrapped.get = ((id: Parameters<typeof namespace.get>[0]) => {
      const stub = originalGet(id);
      return new Proxy(stub, {
        get(target, property, receiver) {
          if (property === 'crm') {
            return async (
              op: string,
              actor: Parameters<typeof target.crm>[1],
              input: Parameters<typeof target.crm>[2],
            ) => {
              if (op === 'fic.jobs.pdfReserve') {
                return {
                  ok: true,
                  value: { key: (input as { pdfR2Key: string }).pdfR2Key, erased: false },
                };
              }
              if (op === 'fic.jobs.pdfAuthorize') {
                authorizeCalls += 1;
                return {
                  ok: true,
                  value:
                    authorizeCalls === 1
                      ? { authorized: true, erased: false }
                      : { authorized: false, erased: true },
                };
              }
              if (op === 'fic.jobs.pdfRelease') return { ok: true, value: { released: true } };
              if (op === 'fic.jobs.pdf') {
                throw new Error('an upload deleted by erasure must not attach');
              }
              return target.crm(op, actor, input);
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
    }) as typeof namespace.get;
    h.env.TENANT_DB = wrapped;

    const response = await bearer(
      h,
      'POST',
      '/api/v2/t/acme/apps/fattureincloud/jobs/document-1/pdf',
      installed.access,
      {
        leaseToken: 'lease-1',
        base64_pdf: Buffer.from('%PDF-1.4\nprivate test').toString('base64'),
      },
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ attached: false, erased: true });
    expect(lockEtags).toHaveLength(2);
    expect(lockEtags[0]).not.toBe(lockEtags[1]);
    expect(pdfUploadAttempts).toBe(1);
    expect(stored.size).toBe(0);
    expect(deleted).toEqual([
      'tenants/t_acme/fattureincloud/document-1/private.pdf',
      'tenants/t_acme/fattureincloud/document-1/private.pdf',
    ]);
  });
});
