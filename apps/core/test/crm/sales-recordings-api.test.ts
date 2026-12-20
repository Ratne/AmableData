import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeTenantDbNamespace } from './helpers';

const BASE = '/api/v2/t/acme';
let h: Harness;
let owner: TestClient;
let seller: TestClient;
let otherSeller: TestClient;
let sellerId: string;
let otherSellerId: string;

function makeWav(): Uint8Array {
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

function memoryR2(): R2Bucket {
  const objects = new Map<string, Uint8Array>();
  const collect = async (body: ReadableStream<Uint8Array>) => {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  };
  return {
    async put(key: string, value: ReadableStream<Uint8Array>) {
      objects.set(key, await collect(value));
      return null as never;
    },
    async get(key: string, options?: { range?: Record<string, number> }) {
      const whole = objects.get(key);
      if (whole === undefined) return null;
      const offset = options?.range?.['offset'] ?? 0;
      const length = options?.range?.['length'] ?? whole.length;
      const bytes = whole.slice(offset, offset + length);
      const response = new Response(bytes);
      return {
        key,
        version: 'test',
        size: whole.length,
        etag: 'etag',
        httpEtag: 'etag',
        uploaded: new Date(),
        httpMetadata: { contentType: 'audio/wav' },
        customMetadata: undefined,
        range: options?.range,
        checksums: {},
        body: response.body,
        bodyUsed: false,
        arrayBuffer: () => response.arrayBuffer(),
        text: () => response.text(),
        json: () => response.json(),
        blob: () => response.blob(),
        writeHttpMetadata(headers: Headers) {
          headers.set('content-type', 'audio/wav');
        },
      } as unknown as R2ObjectBody;
    },
    async delete(key: string | string[]) {
      if (Array.isArray(key)) key.forEach((value) => objects.delete(value));
      else objects.delete(key);
    },
    async head(key: string) {
      return objects.has(key) ? ({ key, size: objects.get(key)!.length } as R2Object) : null;
    },
    async list() {
      return { objects: [], truncated: false, delimitedPrefixes: [] };
    },
    async createMultipartUpload() {
      throw new Error('not used');
    },
    async resumeMultipartUpload() {
      throw new Error('not used');
    },
  } as unknown as R2Bucket;
}

async function raw(
  client: TestClient,
  method: string,
  path: string,
  body?: Uint8Array,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request(
    `${ORIGIN}${path}`,
    {
      method,
      headers: {
        origin: ORIGIN,
        'x-amable-csrf': '1',
        ...(client.cookies.size > 0
          ? { cookie: [...client.cookies].map(([key, value]) => `${key}=${value}`).join('; ') }
          : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    },
    h.env,
  );
}

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace(() => h.clock.now);
  h.env.FILES = memoryR2();
  const tenant = await seedTenant(h, 'acme');
  const ownerUser = await seedUser(h, { email: 'recordings-owner@example.com' });
  const sellerUser = await seedUser(h, { email: 'recordings-seller@example.com' });
  const otherSellerUser = await seedUser(h, { email: 'recordings-other@example.com' });
  await addMember(h, ownerUser.id, tenant.id, 'owner');
  await addMember(h, sellerUser.id, tenant.id, 'sales');
  await addMember(h, otherSellerUser.id, tenant.id, 'sales');
  owner = await login(h, 'recordings-owner@example.com');
  seller = await login(h, 'recordings-seller@example.com');
  otherSeller = await login(h, 'recordings-other@example.com');
  sellerId = sellerUser.id;
  otherSellerId = otherSellerUser.id;
});

describe('sales recording REST routes', () => {
  it('streams private audio, supports byte ranges, and revokes access outside the owner scope', async () => {
    const group = await owner.post(`${BASE}/sales/groups`, {
      name: 'Audio',
      mode: 'queue',
      members: [
        { user_id: sellerId, member_role: 'seller', active: true, round_robin: true, position: 0 },
        {
          user_id: otherSellerId,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    expect(group.status).toBe(201);
    expect(
      (
        await owner.patch(`${BASE}/sales/settings`, {
          enabled: true,
          default_group_id: group.body['id'],
          recordings_enabled: true,
          recordings_policy_reference: 'POLICY-2026-01',
          recordings_retention_days: 30,
          version: 0,
        })
      ).status,
    ).toBe(200);
    const pipeline = await owner.post(`${BASE}/pipelines`, { name: 'Audio pipeline' });
    const contact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Ada',
      owner_id: sellerId,
      phones: [{ number: '+393331234567' }],
    });
    const opportunity = await owner.post(`${BASE}/opportunities`, {
      title: 'Call',
      pipeline_id: pipeline.body['id'],
      contact_id: contact.body['id'],
      owner_id: sellerId,
    });
    const intent = await seller.post(`${BASE}/sales/calls/intents`, {
      intent_key: 'recording-api-call',
      contact_id: contact.body['id'],
      opportunity_id: opportunity.body['id'],
    });
    const saved = await seller.post(
      `${BASE}/sales/calls/intents/${String(intent.body['id'])}/record`,
      {
        version: 1,
        started_at: intent.body['started_at'],
        outcome: 'answered',
        duration_seconds: 24,
        note: 'Audio test',
      },
    );
    const callId = String((saved.body['call'] as Record<string, unknown>)['id']);
    const reportQuery = new URLSearchParams({
      from: '2026-01-01T00:00:00.000Z',
      to: '2027-01-01T00:00:00.000Z',
      page: '1',
      per_page: '25',
    }).toString();
    const report = await seller.get(`${BASE}/sales/analytics/calls?${reportQuery}`);
    expect(report.status).toBe(200);
    expect(report.body['data'] as Array<Record<string, unknown>>).toContainEqual(
      expect.objectContaining({ id: callId, contact_name: 'Ada', outcome: 'answered' }),
    );
    const hiddenReport = await otherSeller.get(`${BASE}/sales/analytics/calls?${reportQuery}`);
    expect(hiddenReport.status).toBe(200);
    expect(hiddenReport.body['total']).toBe(0);
    const csv = await raw(seller, 'GET', `${BASE}/sales/analytics/calls.csv?${reportQuery}`);
    expect(csv.status).toBe(200);
    const csvBody = await csv.text();
    expect(csvBody).toContain('duration_seconds_declared');
    expect(csvBody).toContain('Ada');
    expect(csvBody).not.toContain('Audio test');

    const bytes = makeWav();
    const uploaded = await raw(seller, 'PUT', `${BASE}/sales/calls/${callId}/recording`, bytes, {
      'content-type': 'audio/wav',
      'content-length': String(bytes.length),
    });
    expect(uploaded.status).toBe(200);
    const recording = (await uploaded.json()) as Record<string, unknown>;
    expect(recording).toMatchObject({
      call_id: callId,
      content_type: 'audio/wav',
      size_bytes: bytes.length,
    });
    expect(recording['object_key']).toBeUndefined();

    const contentPath = `${BASE}/sales/recordings/${String(recording['id'])}/content`;
    const full = await raw(seller, 'GET', contentPath);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);
    const partial = await raw(seller, 'GET', contentPath, undefined, { range: 'bytes=0-11' });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 0-11/${String(bytes.length)}`);
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.subarray(0, 12));
    expect((await raw(otherSeller, 'GET', contentPath)).status).toBe(404);

    expect(
      (await seller.request('DELETE', `${BASE}/sales/recordings/${String(recording['id'])}`))
        .status,
    ).toBe(200);
    expect((await raw(seller, 'GET', contentPath)).status).toBe(404);
    expect(
      (await seller.post(`${BASE}/sales/recordings/${String(recording['id'])}/restore`)).status,
    ).toBe(200);
    expect((await raw(seller, 'GET', contentPath)).status).toBe(200);
  });
});
