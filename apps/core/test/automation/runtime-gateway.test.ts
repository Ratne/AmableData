import { runtimeCatalogSchema } from '@amable/api-types';
import { FakeR2 } from '../backup/helpers';
import {
  beginHttpRestore,
  endHttpRestore,
  checkHttpRestore,
  approveHttpRestore,
  pendingHttpRestore,
} from '../../src/automation/javascript-policy/restore';
import { describe, it, expect } from 'vitest';
import { createSecretBox } from '@amable/auth/security';
import { engineMigrations } from '../../src/automation/migrations';
import { createNodeSqlDb } from '../crm/helpers';
import { automationPolicyMigration } from '../../src/automation/javascript-policy/migration';
import { saveDestination, runtimeCatalog } from '../../src/automation/javascript-policy/policy';
import { executeGatewayCall } from '../../src/automation/javascript-policy/gateway';

async function fixture(fetchFn: typeof fetch) {
  const db = createNodeSqlDb();
  for (const m of [...engineMigrations.filter((x) => x.id < 5), automationPolicyMigration])
    for (const stmt of m.statements) db.raw.exec(stmt);
  const box = await createSecretBox(btoa('x'.repeat(32)));
  const dest = {
    url: 'https://example.com/check',
    label: 'CRM',
    methods: ['POST'] as ['POST'],
    query_keys: ['page'],
    retry_window_s: 0,
    timeout_ms: 4000,
    requests_per_minute: 20,
    enabled: true,
    expected_revision: 0,
    credential: { header: 'Authorization', value: 'Bearer demo' },
  };
  await saveDestination(db, 'tenant', 'dest', dest, box);
  const execution = {
    source: 'javascript' as const,
    key: 'token:0',
    tenantId: 'tenant',
    automationId: 'a',
    versionId: 'v',
    stepId: 'check',
    enrollmentId: 'e',
    contactId: 'c',
    now: 1,
    assertOutbound: async () => {},
  };
  const request = { url: dest.url + '?page=2', method: 'POST', headers: {}, body: '{"q":7}' };
  const writeBucket = new FakeR2().asBucket();
  const deps = { db, box, writeBucket, now: () => 2000, fetchFn, checkRestore: async () => {} };
  return {
    db,
    deps,
    execution,
    request,
    writeBucket,
    call: (override: Partial<typeof request> = {}, ids = ['dest']) =>
      executeGatewayCall(
        deps,
        execution,
        { ...request, ...override },
        { source: 'javascript', ordinal: 0, allowed: ids },
      ),
    dest,
    box,
  };
}
describe('automation gateway', () => {
  it('stores the credential encrypted, injects it at the destination and replays a completed operation', async () => {
    let calls = 0;
    const f = await fixture(async (_url, init) => {
      calls++;
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer demo');
      return new Response('private response');
    });
    const result = await f.call();
    expect(result.body).toBe('private response');
    expect(await f.call()).toEqual(result);
    expect(calls).toBe(1);
    expect(JSON.stringify(f.db.all('SELECT * FROM eng_http_calls'))).not.toContain(
      'private response',
    );
    expect(
      JSON.stringify(runtimeCatalog(f.db, { available: true, builder_available: true })),
    ).not.toContain('Bearer demo');
  });
  it('requires the approved origin, path, method, query parameters and graph grant', async () => {
    let calls = 0;
    const f = await fixture(async () => {
      calls++;
      return new Response('x');
    });
    for (const url of [
      'https://other.example/check',
      'https://example.com/admin',
      'https://example.com/check?next=x',
      'http://example.com/check',
    ]) {
      await expect(f.call({ url })).rejects.toThrow();
    }
    await expect(f.call({ method: 'GET' })).rejects.toThrow();
    await expect(f.call({}, [])).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it('holds an ambiguous write across retries without sending twice', async () => {
    let calls = 0;
    const f = await fixture(async () => {
      calls++;
      throw new Error('dropped');
    });
    await expect(f.call()).rejects.toMatchObject({ reason: 'reconciliation' });
    await expect(f.call()).rejects.toMatchObject({ reason: 'reconciliation' });
    expect(calls).toBe(1);
  });
  it('refuses to reuse a completed key for another operation', async () => {
    const f = await fixture(async () => new Response('ok'));
    await f.call();
    await expect(f.call({ body: 'changed' })).rejects.toMatchObject({ reason: 'reconciliation' });
  });
  it('returns the exact public settings shape without private database columns', async () => {
    const f = await fixture(async () => new Response('ok'));
    expect(
      runtimeCatalogSchema.parse(
        runtimeCatalog(f.db, { available: true, builder_available: false }),
      ).settings.enabled,
    ).toBe(false);
  });
  it('holds a write after its SQL journal is rewound while its external marker survives', async () => {
    let calls = 0;
    const f = await fixture(async () => {
      calls++;
      return new Response('accepted');
    });
    await f.call();
    f.db.run('DELETE FROM eng_http_calls');
    await expect(f.call()).rejects.toMatchObject({ reason: 'reconciliation' });
    expect(calls).toBe(1);
    expect(f.db.all('SELECT state FROM eng_http_calls')).toEqual([{ state: 'unknown' }]);
  });
  it('rechecks authority after a known external effect without releasing it to the script', async () => {
    let live = true,
      calls = 0;
    const f = await fixture(async () => {
      calls++;
      live = false;
      return new Response('confirmed');
    });
    f.execution.assertOutbound = async () => {
      if (!live) throw new Error('position closed');
    };
    await expect(f.call()).rejects.toThrow('position closed');
    live = true;
    await expect(f.call()).resolves.toMatchObject({ body: 'confirmed' });
    expect(calls).toBe(1);
  });
  it('requires review of the latest completed restore before new sends are allowed', async () => {
    const bucket = new FakeR2().asBucket();
    const a = await beginHttpRestore(bucket, 'one');
    const b = await beginHttpRestore(bucket, 'one');
    await expect(endHttpRestore(bucket, 'one', a)).rejects.toThrow();
    await expect(checkHttpRestore(bucket, 'one')).rejects.toMatchObject({ reason: 'policy' });
    await checkHttpRestore(bucket, 'two');
    await endHttpRestore(bucket, 'one', b);
    const review = await pendingHttpRestore(bucket, 'one');
    await expect(approveHttpRestore(bucket, 'one', a)).rejects.toThrow();
    await approveHttpRestore(bucket, 'one', review!);
    await checkHttpRestore(bucket, 'one');
  });
  it('preserves the first uncertain dispatch when a later retry fails before reaching the provider', async () => {
    let calls = 0,
      now = 1000;
    const f = await fixture(async () => {
      calls++;
      throw new Error('dropped');
    });
    f.deps.now = () => now;
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, expected_revision: 1, retry_window_s: 60 },
      f.box,
    );
    await expect(f.call()).rejects.toThrow();
    let checks = 0;
    f.deps.checkRestore = async () => {
      if (++checks === 2) throw new Error('unavailable before transport');
    };
    await expect(f.call()).rejects.toThrow();
    now = 62000;
    f.deps.checkRestore = async () => {};
    await expect(f.call()).rejects.toMatchObject({ reason: 'reconciliation' });
    expect(calls).toBe(1);
  });
  it('requires reconciliation if credentials or the retry guarantee changes after dispatch', async () => {
    let calls = 0;
    const f = await fixture(async () => {
      calls++;
      throw new Error('dropped');
    });
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, expected_revision: 1, retry_window_s: 60 },
      f.box,
    );
    await expect(f.call()).rejects.toThrow();
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, expected_revision: 2, retry_window_s: 0 },
      f.box,
    );
    await expect(f.call()).rejects.toMatchObject({ reason: 'reconciliation' });
    expect(calls).toBe(1);
  });
  it('keeps grandfathering only for endpoints that the administrator has never taken over', async () => {
    let calls = 0;
    const f = await fixture(async () => {
      calls++;
      return new Response('ok');
    });
    f.db.run('UPDATE eng_js_settings SET enforce_http=0 WHERE id=1');
    const old = 'https://untouched.example/hook';
    const graph = {
      nodes: [
        {
          type: 'sequence',
          steps: [
            { id: 'check', type: 'http_request', url: f.request.url, method: 'POST' },
            { id: 'other', type: 'http_request', url: old, method: 'POST' },
          ],
        },
      ],
    };
    f.db.run(
      "INSERT INTO eng_automations(id,name,draft_graph,signing_secret,created_at,updated_at) VALUES('a','Published',?,'example',0,0)",
      JSON.stringify(graph),
    );
    f.db.run(
      "INSERT INTO eng_versions(id,automation_id,number,graph,settings,published_at) VALUES('v','a',1,?,'{}',0)",
      JSON.stringify(graph),
    );
    f.db.run("INSERT INTO eng_http_legacy(version_id,step_id) VALUES('v','check'),('v','other')");
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, enabled: false, expected_revision: 1 },
      f.box,
    );
    const meta = { ...f.execution, source: 'http' as const };
    await expect(
      executeGatewayCall(f.deps, meta, f.request, { source: 'http', ordinal: 0 }),
    ).rejects.toMatchObject({ reason: 'policy' });
    expect(calls).toBe(0);
    await expect(
      executeGatewayCall(f.deps, meta, { ...f.request, url: old }, { source: 'http', ordinal: 0 }),
    ).rejects.toMatchObject({ reason: 'policy' });
    await executeGatewayCall(
      f.deps,
      { ...meta, stepId: 'other' },
      { ...f.request, url: old },
      { source: 'http', ordinal: 0 },
    );
    expect(calls).toBe(1);
  });
  it('refuses to transmit a retry that expires after the claim and before transport', async () => {
    let calls = 0,
      now = 1000;
    const f = await fixture(async () => {
      calls++;
      throw new Error('dropped');
    });
    f.deps.now = () => now;
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, expected_revision: 1, retry_window_s: 60 },
      f.box,
    );
    await expect(f.call()).rejects.toThrow();
    now = 60999;
    let checks = 0;
    f.deps.checkRestore = async () => {
      if (++checks === 2) now = 61001;
    };
    await expect(f.call()).rejects.toMatchObject({ reason: 'reconciliation' });
    expect(calls).toBe(1);
  });
  it('never restores an old graph credential after rotating or clearing the adopted header', async () => {
    const seen: Headers[] = [];
    const f = await fixture(async (_, init) => {
      seen.push(new Headers(init?.headers));
      return new Response('ok');
    });
    const { adoptHeader } = await import('../../src/automation/javascript-policy/inventory');
    const graph = {
      schema_version: 1,
      nodes: [
        {
          id: 'seq',
          type: 'sequence',
          position: { x: 0, y: 0 },
          steps: [
            {
              id: 's',
              type: 'http_request',
              url: f.dest.url,
              method: 'POST',
              headers: { 'X-Remote-Key': 'legacy-value' },
            },
          ],
        },
      ],
      edges: [],
    };
    f.db.run(
      "INSERT INTO eng_automations(id,name,draft_graph,signing_secret,created_at,updated_at) VALUES('a','Published',?,'example',0,0)",
      JSON.stringify(graph),
    );
    f.db.run(
      "INSERT INTO eng_versions(id,automation_id,number,graph,settings,published_at) VALUES('v','a',1,?,'{}',0)",
      JSON.stringify(graph),
    );
    await adoptHeader(f.db, 'tenant', f.box, {
      version_id: 'v',
      step_id: 's',
      destination_id: 'dest',
      header: 'X-Remote-Key',
      expected_revision: 1,
    });
    const req = { ...f.request, headers: { 'X-Remote-Key': 'legacy-value' } };
    const send = (key: string) =>
      executeGatewayCall(f.deps, { ...f.execution, key, source: 'http' }, req, {
        source: 'http',
        ordinal: 0,
      });
    await send('alpha:0');
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, credential: { header: 'X-New-Key', value: 'rotated' }, expected_revision: 2 },
      f.box,
    );
    await send('beta:0');
    await saveDestination(
      f.db,
      'tenant',
      'dest',
      { ...f.dest, credential: null, expected_revision: 3 },
      f.box,
    );
    await send('gamma:0');
    expect(seen.map((headers) => [headers.get('x-remote-key'), headers.get('x-new-key')])).toEqual([
      ['legacy-value', null],
      [null, 'rotated'],
      [null, null],
    ]);
  });
});
