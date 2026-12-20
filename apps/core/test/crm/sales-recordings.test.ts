import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import {
  SalesRecordingUploadError,
  uploadSalesRecording,
  validSalesRecording,
} from '../../src/crm/sales-recording-files';
import { createTestTenant } from './helpers';

const seller = {
  type: 'user' as const,
  id: 'seller-a',
  role: 'sales' as const,
  canReadSensitive: false,
};

function prepare() {
  const tenant = createTestTenant();
  const group = tenant.op('sales.groups.create', {
    name: 'Audio',
    mode: 'queue',
    members: [
      { user_id: seller.id, member_role: 'seller', active: true, round_robin: true, position: 0 },
    ],
  });
  tenant.op('sales.settings.update', {
    version: 0,
    enabled: true,
    default_group_id: group.id,
    recordings_enabled: true,
    recordings_policy_reference: 'POLICY-2026-01',
    recordings_retention_days: 30,
  });
  const pipeline = tenant.op('pipelines.create', { name: 'Vendite' });
  const contact = tenant.op('contacts.create', {
    given_name: 'Ada',
    owner_id: seller.id,
    phones: [{ number: '+393331234567' }],
  });
  const opportunity = tenant.op('opportunities.create', {
    title: 'Consulenza',
    pipeline_id: pipeline.id,
    contact_id: contact.id,
    owner_id: seller.id,
  });
  const intent = tenant.op(
    'sales.calls.intent.create',
    {
      intent_key: 'audio-call-1',
      contact_id: contact.id,
      opportunity_id: opportunity.id,
    },
    seller,
  );
  const call = tenant.op(
    'sales.calls.record',
    {
      id: intent.id,
      version: intent.version,
      started_at: intent.started_at,
      outcome: 'answered',
      duration_seconds: 45,
      note: 'Ha chiesto la proposta.',
    },
    seller,
  ).call;
  return { tenant, contact, call };
}

function wavBytes(): Uint8Array {
  const bytes = new Uint8Array(48);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    [...value].forEach((character, index) => {
      bytes[offset + index] = character.charCodeAt(0);
    });
  };
  text(0, 'RIFF');
  view.setUint32(4, 40, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, 4, true);
  bytes.set([0, 0, 1, 0], 44);
  return bytes;
}

function fakeR2() {
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    async put(key: string, value: ReadableStream<Uint8Array>) {
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        chunks.push(chunk);
      }
      const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      objects.set(key, bytes);
    },
    async get(key: string) {
      const bytes = objects.get(key);
      return bytes === undefined
        ? null
        : { size: bytes.length, arrayBuffer: async () => bytes.slice().buffer };
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects };
}

describe('sales call recordings', () => {
  it('requires an approved policy, scopes recordings to the current contact owner, and supports archive/restore', () => {
    const fresh = createTestTenant();
    expect(fresh.op('sales.settings.get', undefined).recordings_enabled).toBe(false);
    const unsafeEnable = runCrmOp(
      { db: fresh.db, searchMode: fresh.mode },
      { type: 'user', id: 'admin-a', role: 'admin', canReadSensitive: true },
      'sales.settings.update',
      { version: 0, recordings_enabled: true },
    );
    expect(unsafeEnable).toMatchObject({ ok: false, error: { code: 'validation_failed' } });

    const { tenant, contact, call } = prepare();
    const settings = tenant.op('sales.settings.get', undefined);
    expect(settings).toMatchObject({
      recordings_enabled: true,
      recordings_policy_reference: 'POLICY-2026-01',
    });

    const started = tenant.op(
      'sales.recordings.begin',
      {
        call_id: call.id,
        attempt_key: 'attempt-key-recording-001',
        size_bytes: 48,
        content_type: 'audio/wav',
      },
      seller,
    );
    expect(started.object_key).toMatch(/^sales-recordings\//);
    expect(started.recording_id).toBeTruthy();
    const sha256 = 'a'.repeat(64);
    const recording = tenant.op(
      'sales.recordings.complete',
      {
        id: started.recording_id!,
        attempt_key: 'attempt-key-recording-001',
        sha256,
      },
      seller,
    );
    expect(recording).toMatchObject({
      call_id: call.id,
      size_bytes: 48,
      sha256,
      archived_at: null,
    });
    expect(
      tenant.op('sales.calls.list', { contact_id: contact.id, limit: 20 }, seller).data[0]
        ?.recording,
    ).toEqual(recording);

    const archived = tenant.op('sales.recordings.archive', { id: recording.id }, seller);
    expect(archived.archived_at).not.toBeNull();
    expect(
      tenant.op('sales.calls.list', { contact_id: contact.id, limit: 20 }, seller).data[0]
        ?.recording,
    ).toEqual(archived);
    expect(tenant.op('sales.recordings.restore', { id: recording.id }, seller)).toMatchObject({
      archived_at: null,
    });

    const other = { ...seller, id: 'seller-b' };
    const hidden = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      other,
      'sales.recordings.get',
      { id: recording.id },
    );
    expect(hidden).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('purges expired objects only after their due time and treats cleanup as idempotent', () => {
    const { tenant, call } = prepare();
    const started = tenant.op(
      'sales.recordings.begin',
      {
        call_id: call.id,
        attempt_key: 'attempt-key-expiry-001',
        size_bytes: 48,
        content_type: 'audio/wav',
      },
      seller,
    );
    const before = tenant.op('sales.recordings.expired', { now: tenant.clock.now + 59 * 60_000 });
    expect(before).toEqual([]);
    const due = tenant.op('sales.recordings.expired', { now: tenant.clock.now + 61 * 60_000 });
    expect(due).toEqual([{ id: started.recording_id, object_key: started.object_key }]);
    expect(tenant.op('sales.recordings.markPurged', { ids: [started.recording_id!] })).toBe(1);
    expect(tenant.op('sales.recordings.markPurged', { ids: [started.recording_id!] })).toBe(0);
  });

  it('locks each upload attempt to a unique R2 key and rejects stale completion', () => {
    const { tenant, call } = prepare();
    const first = tenant.op(
      'sales.recordings.begin',
      {
        call_id: call.id,
        attempt_key: 'attempt-key-first-0001',
        size_bytes: 48,
        content_type: 'audio/wav',
      },
      seller,
    );
    expect(() =>
      tenant.op(
        'sales.recordings.begin',
        {
          call_id: call.id,
          attempt_key: 'attempt-key-second-02',
          size_bytes: 48,
          content_type: 'audio/wav',
        },
        seller,
      ),
    ).toThrow(/another recording upload is already in progress/);
    expect(
      tenant.op(
        'sales.recordings.begin',
        {
          call_id: call.id,
          attempt_key: 'attempt-key-first-0001',
          size_bytes: 48,
          content_type: 'audio/wav',
        },
        seller,
      ),
    ).toMatchObject({ object_key: first.object_key, replayed: true });

    expect(
      tenant.op(
        'sales.recordings.fail',
        { id: first.recording_id!, attempt_key: 'attempt-key-first-0001' },
        seller,
      ),
    ).toEqual({ cleanup: true, object_key: first.object_key });
    expect(() =>
      tenant.op(
        'sales.recordings.complete',
        { id: first.recording_id!, attempt_key: 'attempt-key-first-0001', sha256: 'a'.repeat(64) },
        seller,
      ),
    ).toThrow(/expired or cannot be completed/);

    const retry = tenant.op(
      'sales.recordings.begin',
      {
        call_id: call.id,
        attempt_key: 'attempt-key-second-02',
        size_bytes: 48,
        content_type: 'audio/wav',
      },
      seller,
    );
    expect(retry.object_key).not.toBe(first.object_key);
    expect(
      tenant.op(
        'sales.recordings.complete',
        { id: retry.recording_id!, attempt_key: 'attempt-key-second-02', sha256: 'b'.repeat(64) },
        seller,
      ).sha256,
    ).toBe('b'.repeat(64));
  });

  it('validates WAV structure and streams an exact body into private storage with a digest', async () => {
    const bytes = wavBytes();
    expect(validSalesRecording(bytes, 'audio/wav')).toBe(true);
    expect(validSalesRecording(new TextEncoder().encode('RIFFbad!WAVE'), 'audio/wav')).toBe(false);
    const { bucket, objects } = fakeR2();
    const digest = await uploadSalesRecording(
      bucket,
      'sales-recordings/opaque',
      new Blob([bytes]).stream(),
      bytes.length,
      'audio/wav',
    );
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(objects.get('sales-recordings/opaque')).toEqual(bytes);
  });

  it('rejects spoofed, truncated, and overlong upload bodies', async () => {
    const { bucket, objects } = fakeR2();
    const invalid = new TextEncoder().encode('RIFFnot-an-audio-file-content');
    await expect(
      uploadSalesRecording(
        bucket,
        'bad',
        new Blob([invalid]).stream(),
        invalid.length,
        'audio/wav',
      ),
    ).rejects.toBeInstanceOf(SalesRecordingUploadError);
    const wav = wavBytes();
    await expect(
      uploadSalesRecording(
        bucket,
        'short',
        new Blob([wav.subarray(0, 40)]).stream(),
        wav.length,
        'audio/wav',
      ),
    ).rejects.toMatchObject({ reason: 'truncated' });
    const extra = new Uint8Array([...wav, 0]);
    await expect(
      uploadSalesRecording(bucket, 'long', new Blob([extra]).stream(), wav.length, 'audio/wav'),
    ).rejects.toMatchObject({ reason: 'size' });
    expect([...objects.keys()]).toEqual([]);
  });
});
