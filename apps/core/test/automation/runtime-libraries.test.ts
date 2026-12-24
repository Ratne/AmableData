import { describe, it, expect } from 'vitest';
import { sha256Hex } from '@amable/auth';
import { createNodeSqlDb } from '../crm/helpers';
import { FakeR2 } from '../backup/helpers';
import type { Env } from '../../src/env';
import {
  completeLibraryBuild,
  loadLibraries,
  scheduleLibrary,
  toggleLibrary,
} from '../../src/automation/javascript-policy/libraries';
import { automationPolicyMigration } from '../../src/automation/javascript-policy/migration';
import { engineMigrations } from '../../src/automation/migrations';
import {
  changeRuntimeSettings,
  validateRuntimePolicy,
} from '../../src/automation/javascript-policy/policy';
import { publicResolver } from '../../src/automation/javascript-policy/dns';
import { safeFetch } from '@amable/auth/security';

function fixture() {
  const db = createNodeSqlDb();
  for (const m of engineMigrations) for (const sql of m.statements) db.raw.exec(sql);
  const jobs: { jobId: string; name: string; version: string }[] = [];
  const namespace = {
    idFromName: (tenant: string) => tenant,
    get: () => ({
      schedule: async (_tenant: string, job: (typeof jobs)[number]) => {
        jobs.push(job);
      },
    }),
  };
  const env = { AUTOMATION_JS: {}, AUTOMATION_PACKAGES: namespace } as unknown as Env;
  return { db, env, jobs, bucket: new FakeR2().asBucket() };
}
const ref = { name: 'decimal.js', version: '10.6.0' };
describe('installation package policy', () => {
  it('pins a verified digest, checks tenant and content, then enforces revocation', async () => {
    const f = fixture(),
      code = 'module.exports = 6;',
      digest = await sha256Hex(code);
    await scheduleLibrary(f.db, f.env, 'one', ref);
    await scheduleLibrary(f.db, f.env, 'one', ref);
    expect(f.jobs[0]?.jobId).toBe(f.jobs[1]?.jobId);
    const result = { ...f.jobs[0]!, digest, bytes: code.length, license: 'MIT', error: null };
    expect(completeLibraryBuild(f.db, result)).toBe(true);
    expect(completeLibraryBuild(f.db, result)).toBe(false);
    const key = 'automation-js/one/libraries/' + digest + '.js';
    await f.bucket.put(key, code);
    await expect(loadLibraries(f.db, f.bucket, 'one', [ref])).resolves.toEqual({
      'decimal.js': code,
    });
    await expect(loadLibraries(f.db, f.bucket, 'two', [ref])).rejects.toMatchObject({
      reason: 'policy',
    });
    await f.bucket.put(key, code.replace('6', '8'));
    await expect(loadLibraries(f.db, f.bucket, 'one', [ref])).rejects.toMatchObject({
      reason: 'policy',
    });
    toggleLibrary(f.db, ref, false);
    await f.bucket.put(key, code);
    await expect(loadLibraries(f.db, f.bucket, 'one', [ref])).rejects.toMatchObject({
      reason: 'policy',
    });
    expect(completeLibraryBuild(f.db, result)).toBe(false);
  });
  it('does not re-enable a revoked pending build from a late receipt', async () => {
    const f = fixture();
    await scheduleLibrary(f.db, f.env, 'one', ref);
    toggleLibrary(f.db, ref, false);
    expect(
      completeLibraryBuild(f.db, {
        ...f.jobs[0]!,
        digest: 'a'.repeat(64),
        bytes: 10,
        license: 'MIT',
        error: null,
      }),
    ).toBe(false);
    expect(() => toggleLibrary(f.db, ref, true)).toThrow();
  });
  it('preserves a published HTTP step across upgrade only until the explicit cutover', () => {
    const db = createNodeSqlDb();
    for (const m of engineMigrations.filter((x) => x.id < 5))
      for (const sql of m.statements) db.raw.exec(sql);
    const step = {
      id: 'legacy',
      type: 'http_request' as const,
      url: 'https://existing.example/hook',
      method: 'POST' as const,
    };
    const graph = {
      schema_version: 1 as const,
      nodes: [{ id: 'seq', type: 'sequence' as const, position: { x: 0, y: 0 }, steps: [step] }],
      edges: [],
    };
    db.run(
      "INSERT INTO eng_automations(id,name,draft_graph,signing_secret,created_at,updated_at) VALUES('a','Published',?,'example',0,0)",
      JSON.stringify(graph),
    );
    db.run(
      "INSERT INTO eng_versions(id,automation_id,number,graph,settings,published_at) VALUES('v','a',1,?,'{}',0)",
      JSON.stringify(graph),
    );
    for (const sql of automationPolicyMigration.statements) db.raw.exec(sql);
    expect(validateRuntimePolicy(db, graph, 'v')).toEqual([]);
    expect(validateRuntimePolicy(db, graph)).toHaveLength(1);
    const caps = { available: true, builder_available: true };
    expect(() =>
      changeRuntimeSettings(db, { enabled: true, expected_generation: 1 }, caps),
    ).toThrow();
    changeRuntimeSettings(db, { enforce_http: true, enabled: true, expected_generation: 1 }, caps);
    expect(validateRuntimePolicy(db, graph, 'v')).toHaveLength(1);
  });
  it('checks both address families before sending a request to an approved endpoint', async () => {
    const asked: string[] = [];
    let calls = 0;
    const resolver = publicResolver(async (url) => {
      const type = new URL(String(url)).searchParams.get('type')!;
      asked.push(type);
      return Response.json({
        Status: 0,
        Answer: [type === 'A' ? { type: 1, data: '93.184.216.34' } : { type: 28, data: 'fd00::1' }],
      });
    });
    await expect(
      safeFetch(
        'https://api.example/check',
        {},
        {
          resolver,
          fetchFn: async () => {
            calls++;
            return new Response('ok');
          },
        },
      ),
    ).rejects.toThrow();
    expect(asked.sort()).toEqual(['A', 'AAAA']);
    expect(calls).toBe(0);
  });
});
