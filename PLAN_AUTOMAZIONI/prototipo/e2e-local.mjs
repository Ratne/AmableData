import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// This smoke test seeds a local dev installation, then takes the same login and REST paths as the UI.
const server = new URL(process.env.AUTOMATION_LOCAL_ORIGIN ?? 'http://localhost:8787');
if (server.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(server.hostname))
  throw new Error('A local dev origin is required');
const origin = server.origin;
const cookies = new Map();
async function request(method, path, body, expected) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      origin,
      'x-amable-csrf': '1',
      'user-agent': 'Mozilla/5.0 Automation local test',
      cookie: [...cookies].map(([key, val]) => key + '=' + val).join('; '),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';', 1)[0],
      idx = pair.indexOf('=');
    if (idx > 0) {
      const value = pair.slice(idx + 1);
      if (value) cookies.set(pair.slice(0, idx), value);
      else cookies.delete(pair.slice(0, idx));
    }
  }
  const value = await response.json();
  if (expected !== undefined)
    assert.equal(
      response.status,
      expected,
      method + ' ' + path + ' ' + String(value.message ?? value.error ?? ''),
    );
  else if (!response.ok)
    throw new Error(
      method +
        ' ' +
        path +
        ' ' +
        response.status +
        ' ' +
        String(value.message ?? value.error ?? ''),
    );
  return value;
}
const auth = await build({
  entryPoints: [fileURLToPath(new URL('../../packages/auth/src/totp.ts', import.meta.url))],
  platform: 'node',
  bundle: true,
  format: 'esm',
  write: false,
});
const { totpCode } = await import(
  'data:text/javascript;base64,' + Buffer.from(auth.outputFiles[0].text).toString('base64')
);
const seed = await request('POST', '/api/dev/seed');
const { email, password, totpSecret } = seed.admin;
await request('POST', '/api/auth/login', { email, password });
await request('POST', '/api/auth/challenge/verify', {
  method: 'totp',
  code: await totpCode(totpSecret, Date.now()),
});
const base = '/api/v2/t/' + seed.tenant.slug,
  rt = base + '/automationRuntime';
const catalog = await request('GET', rt + '/catalog');
assert.ok(catalog.settings.available);
await request('POST', '/api/auth/step-up/start');
await delay(30500 - (Date.now() % 30000));
await request('POST', '/api/auth/step-up/verify', {
  method: 'totp',
  code: await totpCode(totpSecret, Date.now()),
});
await request('PATCH', rt + '/settings', {
  expected_generation: catalog.settings.generation,
  enforce_http: true,
  enabled: true,
});
const destination = 'smoke-weather',
  url = 'https://weather.example/rome';
const current = catalog.destinations.find((d) => d.id === destination);
await request('PUT', rt + '/destinations/' + destination, {
  label: 'Synthetic weather',
  url,
  methods: ['GET'],
  query_keys: [],
  retry_window_s: 0,
  timeout_ms: 1000,
  requests_per_minute: 60,
  enabled: true,
  expected_revision: current?.revision ?? 0,
});
const step = {
  id: 'calculate',
  type: 'javascript',
  inputs: { value: { type: 'literal', value: 41 } },
  outputs: [{ path: ['answer'], type: 'number' }],
  code: "return { answer: inputData.value+1, hour:time.now('Europe/Rome').hour }",
};
const previewStep = {
  ...step,
  code: "const res=await fetch('https://weather.example/rome'); return {answer:(await res.json()).value, hour:time.now('Europe/Rome').hour, mediaType:res.headers.get('content-type')}",
  destination_ids: [destination],
};
const preview = await request('POST', rt + '/preview', {
  step: previewStep,
  inputData: {},
  now: '2026-03-29T01:30:00Z',
  fixtures: [
    { url, method: 'GET', status: 200, content_type: 'application/json', body: '{"value":42}' },
  ],
});
assert.deepEqual(preview.output, { answer: 42, hour: 3, mediaType: 'application/json' });
assert.equal(preview.requests, 1);
await request('POST', rt + '/preview', { step: previewStep, inputData: {} }, 422);
const contact = await request('POST', base + '/contacts', {
  given_name: 'Synthetic',
  family_name: 'Automation smoke',
});
const pos = { x: 0, y: 0 };
const ref = { type: 'output', step_id: step.id, path: ['answer'] };
const graph = {
  schema_version: 1,
  nodes: [
    { id: 'entry', type: 'goal', position: pos, triggers: [{ type: 'contact_created' }] },
    { id: 'run', type: 'sequence', position: pos, steps: [step] },
    {
      id: 'route',
      type: 'decision',
      position: pos,
      branches: [
        {
          id: 'yes',
          filter: { type: 'group', op: 'and', conditions: [] },
          when: { ...ref, operator: 'gt', value: 40 },
        },
      ],
    },
    {
      id: 'save',
      type: 'sequence',
      position: pos,
      steps: [{ id: 'write', type: 'set_field', field: 'score_value', value: 0, value_from: ref }],
    },
    { id: 'fallback', type: 'sequence', position: pos, steps: [{ id: 'stop', type: 'end' }] },
  ],
  edges: [
    { id: 'a', source: 'entry', target: 'run' },
    { id: 'b', source: 'run', target: 'route' },
    { id: 'c', source: 'route', source_handle: 'yes', target: 'save' },
    { id: 'd', source: 'route', source_handle: 'default', target: 'fallback' },
  ],
};
const automation = await request('POST', base + '/automations', {
  name: 'Local JavaScript ' + Date.now(),
  graph,
});
const path = base + '/automations/' + automation.id;
try {
  await request('POST', path + '/publish', {});
  await request('POST', path + '/enrollments', { contact_id: contact.id, node_id: 'run' });
  const until = Date.now() + 30000;
  let score;
  do {
    const c = await request('GET', base + '/contacts/' + contact.id);
    score = c.score_value;
    if (score === 42) break;
    await delay(400);
  } while (Date.now() < until);
  if (score !== 42) {
    const detail = await request('GET', path + '/enrollments');
    const errors = detail.data.flatMap((e) =>
      e.positions.map((p) => ({ status: p.status, error: p.last_error })),
    );
    throw new Error('Expected score 42. ' + JSON.stringify(errors));
  }
  console.log(
    JSON.stringify({
      preview: preview.output,
      simulated_requests: preview.requests,
      contact_score: score,
    }),
  );
} finally {
  await request('POST', path + '/unpublish', {});
}
