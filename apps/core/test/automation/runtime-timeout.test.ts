import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSecretBox } from '@amable/auth/security';
import { FakeR2 } from '../backup/helpers';
import { createEngineHarness, TEST_ENCRYPTION_KEY } from './helpers';
import {
  saveDestination,
  changeRuntimeSettings,
  runtimeSettings,
} from '../../src/automation/javascript-policy/policy';
import { TenantJavaScript } from '../../src/automation/javascript-policy/service';
import type { Env } from '../../src/env';
import type { StepOf } from '@amable/api-types';

const url = 'https://approved.example/check';
type Callback = (text: string) => Promise<string>;
const cmd = JSON.stringify({ url, method: 'POST', headers: {}, body: '{}' });
const complete = () => JSON.stringify({ ok: true, logs: [], outputJson: '42' });

async function setup(run: (wire: string, callback: Callback) => Promise<string>) {
  const h = createEngineHarness(),
    box = await createSecretBox(TEST_ENCRYPTION_KEY);
  const env = {
    AUTH_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    FILES: new FakeR2().asBucket(),
    AUTOMATION_JS: { get: () => ({ getEntrypoint: () => ({ run }) }) },
  } as unknown as Env;
  const service = new TenantJavaScript(h.db, env, 'tenant', async () => box);
  await saveDestination(
    h.db,
    'tenant',
    'dest',
    {
      label: 'Test',
      url,
      methods: ['POST'],
      query_keys: [],
      enabled: true,
      requests_per_minute: 60,
      retry_window_s: 60,
      timeout_ms: 15000,
      expected_revision: 0,
    },
    box,
  );
  changeRuntimeSettings(
    h.db,
    { enabled: true, expected_generation: runtimeSettings(h.db, service.capabilities).generation },
    service.capabilities,
  );
  const step: StepOf<'javascript'> = {
    id: 'js',
    type: 'javascript',
    inputs: {},
    outputs: [],
    destination_ids: ['dest'],
    code: 'return 42',
  };
  const meta = {
    source: 'javascript' as const,
    step,
    inputData: {},
    key: 'pos:0',
    tenantId: 'tenant',
    automationId: 'a',
    versionId: 'v',
    stepId: 'js',
    contactId: 'c',
    enrollmentId: 'e',
    now: 1,
    assertOutbound: async () => {},
  };
  return { h, run: () => service.run(meta) };
}
function transport(send: () => Promise<Response>) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const dest = new URL(String(input));
    if (dest.hostname === 'cloudflare-dns.com')
      return Response.json({
        Status: 0,
        Answer: dest.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [],
      });
    return send();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('JavaScript gateway reconciliation during asynchronous completion', () => {
  it('keeps the timed-out write visible even when the network callback settles late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const arrived = deferred<void>(),
      response = deferred<Response>(),
      finished = deferred<void>();
    let sends = 0;
    transport(async () => {
      sends++;
      arrived.resolve();
      return response.promise;
    });
    const f = await setup(async (_, call) => {
      try {
        await call(cmd);
        return complete();
      } finally {
        finished.resolve();
      }
    });
    const run = f.run().catch((error: unknown) => error);
    await arrived.promise;
    await vi.advanceTimersByTimeAsync(15010);
    await expect(run).resolves.toMatchObject({ reason: 'reconciliation' });
    response.resolve(new Response('confirmed'));
    await finished.promise;
    expect(f.h.db.all('SELECT state,dispatched,sealed_response FROM eng_http_calls')).toEqual([
      { state: 'unknown', dispatched: 1, sealed_response: null },
    ]);
    expect(sends).toBe(1);
  });
  it('exposes a diverged write if the replay takes a different path after the first transport error', async () => {
    let calls = 0,
      skip = false;
    transport(async () => {
      calls++;
      throw new Error('transport interrupted');
    });
    const f = await setup(async (_, gateway) => {
      if (!skip) await gateway(cmd);
      return complete();
    });
    await expect(f.run()).rejects.toThrow();
    expect(f.h.db.all('SELECT state FROM eng_http_calls')).toEqual([{ state: 'retryable' }]);
    skip = true;
    await expect(f.run()).rejects.toMatchObject({ reason: 'reconciliation' });
    expect(f.h.db.all('SELECT state FROM eng_http_calls')).toEqual([{ state: 'diverged' }]);
    expect(calls).toBe(1);
  });
});
