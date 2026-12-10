import type { FormDefinitionInput, SubmitPayloadInput } from '@amable/forms';
import { decodeTime } from 'ulid';
import { beforeEach, describe, expect, it } from 'vitest';
import { archiveTenant, type ArchiveDoStub } from '../../src/archive/scheduler';
import type { Env } from '../../src/env';
import { FakeR2 } from '../backup/helpers';
import { decryptSubmission } from '../../src/forms/crypto';
import { fileContentMatches } from '../../src/forms/files';
import { formsGatewayHandlers, formsGatewayRawHandlers } from '../../src/forms/gateway';
import { GatewayError } from '../../src/public/context';
import type { TestTenant } from '../crm/helpers';
import { addMember, createHarness, login, seedTenant, seedUser, type Harness, type TestClient } from '../helpers/harness';
import { fakeR2, installFixedLengthStream } from '../pages/helpers';
import { collectWaits, gatewayCtx, inspectableTenantDb, useFormsFakes } from './helpers';

installFixedLengthStream();

const BASE = '/api/v2/t/acme';
const TENANT = { id: '', slug: 'acme' };
const PDF = new TextEncoder().encode('%PDF-1.7\nsample pdf body');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>');

let h: Harness;
let db: TestTenant;
let r2: ReturnType<typeof fakeR2>;
let owner: TestClient;
let formId: string;

function definition(overrides: Partial<FormDefinitionInput> = {}): FormDefinitionInput {
  return {
    fields: [
      { id: 'f1', kind: 'email', key: 'email', label: 'Email', required: true, map_to: 'email' },
      { id: 'f2', kind: 'file', key: 'cv', label: 'CV', required: true, accept: ['pdf'], max_file_mb: 1 },
      { id: 'f3', kind: 'file', key: 'photos', label: 'Photos', multiple: true, max_files: 2, accept: ['png', 'jpg'] },
    ],
    ...overrides,
  };
}

/** The widget's body: 4-byte header length, JSON header, then each file's bytes. */
function filesBody(
  payload: SubmitPayloadInput,
  files: ReadonlyArray<{ field: string; name: string; bytes: Uint8Array; size?: number }>,
  extra = new Uint8Array(0),
): Uint8Array {
  const header = new TextEncoder().encode(
    JSON.stringify({ payload, files: files.map((f) => ({ field: f.field, name: f.name, size: f.size ?? f.bytes.length })) }),
  );
  const parts = [new Uint8Array(4), header, ...files.map((f) => f.bytes), extra];
  new DataView(parts[0]!.buffer).setUint32(0, header.length);
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Streams the body in small chunks, so reads cross chunk edges like a real upload. */
function chunked(bytes: Uint8Array, size = 7): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(ctrl) {
      if (offset >= bytes.length) return ctrl.close();
      ctrl.enqueue(bytes.slice(offset, offset + size));
      offset += size;
    },
  });
}

async function submitFiles(body: Uint8Array, chunk = 7) {
  const handler = formsGatewayRawHandlers['forms.submitFiles'];
  if (handler === undefined) throw new Error('forms.submitFiles missing');
  const waits = collectWaits();
  const request = new Request('https://core.internal/_edge/raw', { method: 'POST', body: chunked(body, chunk), duplex: 'half' } as RequestInit);
  try {
    const response = await handler(gatewayCtx(h.env, waits.ctx, TENANT), { formId }, request);
    await waits.flush();
    return { status: response.status, body: (await response.json()) as { ok: boolean; value: { submission_id: string } } };
  } catch (error) {
    if (error instanceof GatewayError) return { status: error.status, error: error.toBody() };
    throw error;
  }
}

async function storedValues(submissionId: string): Promise<Record<string, unknown>> {
  const row = db.db.all<{ ciphertext: string }>(`SELECT ciphertext FROM form_submissions WHERE id = ?`, submissionId)[0];
  if (row === undefined) throw new Error('submission missing');
  return (await decryptSubmission(h.services.secretBox, TENANT.id, submissionId, row.ciphertext)).values;
}

const keysUnder = (prefix: string) => [...r2.objects.keys()].filter((key) => key.startsWith(prefix));

beforeEach(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  r2 = fakeR2();
  h.env.FILES = r2;
  const acme = await seedTenant(h, 'acme');
  TENANT.id = acme.id;
  db = tenants.tenant(acme.id);
  const user = await seedUser(h, { email: 'owner@acme.test' });
  await addMember(h, user.id, acme.id, 'owner');
  owner = await login(h, user.email);
  useFormsFakes();
  formId = db.op('forms.create', { name: 'Jobs', definition: definition() }).id;
});

describe('file content check', () => {
  it('accepts files whose bytes match their extension and refuses the others', () => {
    expect(fileContentMatches('cv.pdf', PDF)).toBe(true);
    expect(fileContentMatches('photo.PNG', PNG)).toBe(true);
    expect(fileContentMatches('cv.pdf', HTML)).toBe(false);
    expect(fileContentMatches('photo.png', PDF)).toBe(false);
    expect(fileContentMatches('notes.txt', new TextEncoder().encode('plain text'))).toBe(true);
    expect(fileContentMatches('notes.txt', new Uint8Array([0x4d, 0x5a, 0, 0]))).toBe(false);
    expect(fileContentMatches('cv.docx', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]))).toBe(true);
    expect(fileContentMatches('page.html', HTML)).toBe(false);
    // UTF-16 text (Excel "Unicode text") carries NUL bytes after its byte order mark.
    expect(fileContentMatches('export.csv', new Uint8Array([0xff, 0xfe, 0x61, 0, 0x2c, 0]))).toBe(true);
  });
});

describe('submit with files', () => {
  it('stores the files privately, lists them in the values, serves them to the CRM and erases them with the submission', async () => {
    const result = await submitFiles(
      filesBody({ values: { email: 'ada@example.com', cv: 'forged' } }, [
        { field: 'cv', name: 'Ada CV.pdf', bytes: PDF },
        { field: 'photos', name: 'me.png', bytes: PNG },
        { field: 'photos', name: 'me2.png', bytes: PNG },
      ]),
    );
    expect(result.status).toBe(200);
    const submissionId = result.body!.value.submission_id;
    const values = await storedValues(submissionId);
    expect(values['email']).toBe('ada@example.com');
    const cv = values['cv'] as Array<{ id: string; name: string; size: number; type: string }>;
    expect(cv).toEqual([{ id: expect.stringMatching(/^[0-9A-Z]{26}$/), name: 'Ada CV.pdf', size: PDF.length, type: 'application/pdf' }]);
    expect((values['photos'] as unknown[]).length).toBe(2);
    const prefix = `tenants/${TENANT.id}/form-files/${submissionId}/`;
    expect(keysUnder(prefix)).toHaveLength(3);
    expect(r2.objects.get(`${prefix}${cv[0]!.id}.pdf`)).toEqual(PDF);

    const download = await owner.get(`${BASE}/forms/${formId}/submissions/${submissionId}/files/${cv[0]!.id}`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/pdf');
    expect(download.headers.get('content-disposition')).toContain('Ada CV.pdf');
    expect(download.body['text']).toBe(new TextDecoder().decode(PDF));
    expect((await owner.get(`${BASE}/forms/${formId}/submissions/${submissionId}/files/nope`)).status).toBe(404);

    expect((await owner.delete(`${BASE}/forms/${formId}/submissions/${submissionId}`)).status).toBe(200);
    expect(keysUnder(prefix)).toHaveLength(0);
  });

  it('stores nothing when a file is not what its name says', async () => {
    const result = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [
        { field: 'photos', name: 'me.png', bytes: PNG },
        { field: 'cv', name: 'cv.pdf', bytes: HTML },
      ]),
    );
    expect(result).toMatchObject({ status: 422, error: { code: 'validation_failed', details: [{ path: 'cv', message: 'invalid_file_type' }] } });
    expect(r2.objects.size).toBe(0);
    expect(db.db.all(`SELECT id FROM form_submissions`)).toHaveLength(0);
  });

  it('refuses wrong formats, too many or too large files before storing anything', async () => {
    const wrongType = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.png', bytes: PNG }]),
    );
    expect(wrongType).toMatchObject({ status: 422, error: { details: [{ path: 'cv', message: 'invalid_file_type' }] } });
    const tooMany = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [
        { field: 'cv', name: 'cv.pdf', bytes: PDF },
        ...[1, 2, 3].map((n) => ({ field: 'photos', name: `p${String(n)}.png`, bytes: PNG })),
      ]),
    );
    expect(tooMany).toMatchObject({ status: 422, error: { details: [{ path: 'photos', message: 'too_many_files' }] } });
    const tooLarge = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.pdf', bytes: PDF, size: 2 * 1024 * 1024 }]),
    );
    expect(tooLarge).toMatchObject({ status: 422, error: { details: [{ path: 'cv', message: 'file_too_large' }] } });
    expect(r2.objects.size).toBe(0);
  });

  it('cleans up when the body is shorter or longer than its header says', async () => {
    const short = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [
        { field: 'cv', name: 'cv.pdf', bytes: PDF },
        { field: 'photos', name: 'me.png', bytes: PNG, size: PNG.length + 10 },
      ]),
    );
    expect(short).toMatchObject({ status: 400 });
    const long = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.pdf', bytes: PDF }], new Uint8Array([1, 2, 3])),
    );
    expect(long).toMatchObject({ status: 400 });
    expect(r2.objects.size).toBe(0);
    expect(db.db.all(`SELECT id FROM form_submissions`)).toHaveLength(0);
  });

  it('keeps no file of a field hidden by its rules', async () => {
    db.op('forms.update', {
      id: formId,
      data: {
        definition: definition({
          fields: (definition().fields ?? []).map((field) =>
            field.key === 'photos'
              ? { ...field, visible_if: [{ field_key: 'email', op: 'equals', value: 'never@example.com' }] }
              : field,
          ),
        }),
      },
    });
    const result = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [
        { field: 'photos', name: 'me.png', bytes: PNG },
        { field: 'cv', name: 'cv.pdf', bytes: PDF },
      ]),
    );
    expect(result.status).toBe(200);
    const values = await storedValues(result.body!.value.submission_id);
    expect(values['photos']).toBeUndefined();
    expect(r2.objects.size).toBe(1);
  });

  it('never takes file values from the JSON submit', async () => {
    const handler = formsGatewayHandlers['forms.submit'];
    const waits = collectWaits();
    const attempt = handler?.(gatewayCtx(h.env, waits.ctx, TENANT), {
      formId,
      payload: { values: { email: 'ada@example.com', cv: ['cv.pdf'] } },
    });
    await expect(attempt).rejects.toMatchObject({ status: 422, details: [{ path: 'cv', message: 'required' }] });
    expect(r2.objects.size).toBe(0);
  });
  it.each([7, 65_536])('streams files larger than the checked head intact (chunks of %i bytes)', async (chunk) => {
    const big = new Uint8Array(300_000);
    big.set(new TextEncoder().encode('%PDF-1.7\n'));
    for (let i = 9; i < big.length; i++) big[i] = (i * 31) % 251;
    const photo = new Uint8Array(5_000);
    photo.set(PNG);
    const result = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [
        { field: 'cv', name: 'cv.pdf', bytes: big },
        { field: 'photos', name: 'me.png', bytes: photo },
      ]),
      chunk,
    );
    expect(result.status).toBe(200);
    const stored = [...r2.objects.entries()].sort(([a], [b]) => (a.endsWith('.pdf') ? -1 : b.endsWith('.pdf') ? 1 : 0));
    expect(stored.map(([, bytes]) => bytes)).toEqual([big, photo]);
  });

  it('keeps only the names of a suspected bot and refuses entries for other fields', async () => {
    const suspect = await submitFiles(
      filesBody({ values: { email: 'bot@example.com' }, hp: 'filled' }, [{ field: 'cv', name: 'cv.pdf', bytes: PDF }]),
    );
    expect(suspect.status).toBe(200);
    expect(r2.objects.size).toBe(0);
    expect((await storedValues(suspect.body!.value.submission_id))['cv']).toEqual([
      { id: '', name: 'cv.pdf', size: PDF.length, type: 'application/pdf' },
    ]);
    const wrongField = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'email', name: 'cv.pdf', bytes: PDF }]),
    );
    expect(wrongField).toMatchObject({ status: 400 });
  });

  it('counts only the submissions whose files get stored against the file budget', async () => {
    const valid = () =>
      submitFiles(filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.pdf', bytes: PDF }]));
    for (let i = 0; i < 5; i++) {
      const refused = await submitFiles(filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.png', bytes: PNG }]));
      expect(refused.status).toBe(422);
    }
    for (let i = 0; i < 20; i++) expect((await valid()).status).toBe(200);
    expect(await valid()).toMatchObject({ status: 429 });
  });

  it('keeps the files when the submission is stored but queuing fails', async () => {
    h.env.FORM_SUBMISSIONS = { send: () => Promise.reject(new Error('queue down')) } as unknown as Queue<unknown>;
    await expect(
      submitFiles(filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.pdf', bytes: PDF }])),
    ).rejects.toThrow('queue down');
    expect(db.db.all(`SELECT id FROM form_submissions`)).toHaveLength(1);
    expect(r2.objects.size).toBe(1);
  });

  it('downloads a file of a submission moved to the archive', async () => {
    const bucket = new FakeR2();
    h.env.FILES = bucket.asBucket();
    h.env.MAIL_DB = {
      idFromName: (name: string) => name,
      get: () => ({ archive: () => Promise.resolve({ ok: true, value: [] }), storageInfo: () => Promise.resolve({ bytes: 0 }) }),
    } as unknown as Env['MAIL_DB'];
    const result = await submitFiles(
      filesBody({ values: { email: 'ada@example.com' } }, [{ field: 'cv', name: 'cv.pdf', bytes: PDF }]),
    );
    const submissionId = result.body!.value.submission_id;
    const cv = (await storedValues(submissionId))['cv'] as Array<{ id: string }>;
    // In production the id and created_at share one clock; here the id comes from the harness clock.
    db.db.run(`UPDATE form_submissions SET created_at = ? WHERE id = ?`, decodeTime(submissionId), submissionId);
    const report = await archiveTenant(
      {
        bucket: bucket.asBucket(),
        db: h.env.DB,
        stub: (id, which) =>
          which === 'tenant_db'
            ? (h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(id)) as unknown as ArchiveDoStub)
            : { archive: (op) => Promise.resolve({ ok: true as const, value: op === 'purgeOutbox' ? { deleted: 0 } : [] }) },
        // Years later: the submission is past the retention window.
        now: () => Date.now() + 5 * 365 * 86_400_000,
      },
      TENANT.id,
      Date.now() + 5 * 365 * 86_400_000 + 60_000,
    );
    expect(report.complete).toBe(true);
    expect(db.db.all(`SELECT id FROM form_submissions`)).toHaveLength(0);
    const download = await owner.get(`${BASE}/forms/${formId}/submissions/${submissionId}/files/${cv[0]!.id}`);
    expect(download.status).toBe(200);
    expect(download.body['text']).toBe(new TextDecoder().decode(PDF));
  });
});
