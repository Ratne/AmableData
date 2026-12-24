import { expect, it } from 'vitest';
import { createSecretBox } from '@amable/auth/security';
import { FakeR2 } from '../backup/helpers';
import { executeGatewayCall } from '../../src/automation/javascript-policy/gateway';
import type { AutomationExecution } from '../../src/automation/ports';
import { createEngineHarness, edge, goal, graph, seq, TEST_ENCRYPTION_KEY } from './helpers';

const url = 'https://orders.example.com/accepted';
const http = seq('post', [
  { type: 'http_request', id: 'send', url, method: 'POST', payload: 'none' },
]);
const entry = goal('root', [{ type: 'api', call_name: 'purchase' }]);

// Rewind the Engine database to the state before an API goal, preserving the external service and R2.
function rewindEvent(h: ReturnType<typeof createEngineHarness>) {
  h.db.transaction(() => {
    for (const name of [
      'eng_http_calls',
      'eng_tokens',
      'eng_goal_hits',
      'eng_enrollments',
      'eng_step_runs',
      'eng_logs',
      'eng_processed_events',
      'eng_node_stats',
    ]) {
      h.db.run('DELETE FROM ' + name);
    }
    h.db.run("DELETE FROM eng_jobs WHERE kind='token'");
  });
}

it('reconstructs the same effect after restoring before enrollment and branch creation, with separate keys for siblings and new events', async () => {
  const seen: AutomationExecution[] = [];
  const deliveries: string[] = [];
  const bucket = new FakeR2().asBucket();
  const box = await createSecretBox(TEST_ENCRYPTION_KEY);
  let restored = false;
  const h = createEngineHarness({
    automationHttp: async (meta, request) => {
      seen.push(meta);
      return executeGatewayCall(
        {
          db: h.db,
          box,
          writeBucket: bucket,
          now: () => h.clock.now,
          checkRestore: async () => restored,
          fetchFn: async (_url, init) => {
            deliveries.push(new Headers(init.headers).get('idempotency-key')!);
            return new Response('ok');
          },
        },
        meta,
        request,
        { source: 'http', ordinal: 0 },
      );
    },
  });
  await h.authorizeHttp(url, 'POST');
  await h.publish(
    graph(
      [entry, seq('a', []), seq('b', []), http],
      [edge('root', 'a'), edge('root', 'b'), edge('a', 'post'), edge('b', 'post')],
    ),
    { reentry: 'multiple' },
  );
  const contact = h.contact();
  const fire = async (event_id: string) => {
    await h.engine.triggerApiGoal({
      callName: 'purchase',
      data: { contact_id: contact, event_id },
    });
    await h.flush();
  };
  await fire('order-one');
  expect(deliveries).toHaveLength(2);
  const first = seen.map((item) => item.effectKey).sort();
  const before = seen.map((item) => item.key);
  rewindEvent(h);
  restored = true;
  await fire('order-one');
  expect(
    seen
      .slice(2)
      .map((item) => item.key)
      .some((key) => before.includes(key)),
  ).toBe(false);
  expect(deliveries).toHaveLength(2);
  expect(new Set(first).size).toBe(2);
  expect(
    seen
      .slice(2)
      .map((item) => item.effectKey)
      .sort(),
  ).toEqual(first);
  expect(h.db.all('SELECT status FROM eng_tokens WHERE node_id = ?', 'post')).toEqual([
    { status: 'reconciliation' },
    { status: 'reconciliation' },
  ]);
  const active = h.db.all<{ automation_id: string }>(
    'SELECT automation_id FROM eng_enrollments',
  )[0]!.automation_id;
  h.engine.removeContact({ id: active, contactId: contact });
  await fire('order-two');
  expect(deliveries).toHaveLength(4);
  expect(new Set(deliveries).size).toBe(4);
});

it('invalidates an in-flight HTTP claim on removal and discards a late private response', async () => {
  let begin!: () => void, finish!: (response: Response) => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const h = createEngineHarness();
  h.setFetch(async () => {
    begin();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await h.authorizeHttp(url, 'POST');
  const id = await h.publish(graph([entry, http], [edge('root', 'post')]));
  const contact = h.contact();
  await h.engine.triggerApiGoal({
    callName: 'purchase',
    data: { contact_id: contact, event_id: 'late-response' },
  });
  const execution = h.flush();
  await started;
  const claim = h.db.all<{ claim: string }>('SELECT claim FROM eng_http_calls')[0]!.claim;
  h.engine.removeContact({ id, contactId: contact });
  finish(new Response('PRIVATE-LATE-RESPONSE'));
  await execution;
  expect(h.db.all('SELECT sealed_response FROM eng_http_calls')).toEqual([
    { sealed_response: null },
  ]);
  expect(h.db.all<{ claim: string }>('SELECT claim FROM eng_http_calls')[0]?.claim).not.toBe(claim);
  expect(h.fetchCalls).toHaveLength(1);
  expect(h.db.all('SELECT status FROM eng_tokens')).toEqual([{ status: 'cancelled' }]);
});

it('reconstructs the path through a cross-automation transfer and propagates legacy causes', async () => {
  const seen: AutomationExecution[] = [];
  const h = createEngineHarness({
    javascript: {
      run: async (execution) => {
        seen.push(execution);
        return { output: null };
      },
    },
  });
  const target = await h.publish(
    graph(
      [
        goal('target', [{ type: 'api', call_name: 'target' }]),
        seq('s', [
          { type: 'javascript', id: 'calculate', inputs: {}, outputs: [], code: 'return null' },
        ]),
      ],
      [edge('target', 's')],
    ),
    { reentry: 'multiple' },
  );
  const source = await h.publish(
    graph(
      [
        entry,
        seq('transfer', [
          { type: 'add_to_sequence', id: 'move', automation_id: target, node_id: 's' },
        ]),
      ],
      [edge('root', 'transfer')],
    ),
    { reentry: 'multiple' },
  );
  const contact = h.contact();
  const fire = () =>
    h.engine.triggerApiGoal({
      callName: 'purchase',
      data: { contact_id: contact, event_id: 'stable-transfer' },
    });
  await fire();
  await h.flush();
  expect(seen).toHaveLength(1);
  rewindEvent(h);
  await fire();
  await h.flush();
  expect(seen).toHaveLength(2);
  expect(seen[0]?.key).not.toBe(seen[1]?.key);
  expect(seen[0]?.effectKey).toMatch(/^[a-f0-9]{64}$/);
  expect(seen[1]?.effectKey).toBe(seen[0]?.effectKey);
  rewindEvent(h);
  await fire();
  h.db.run('UPDATE eng_tokens SET effect_path=NULL WHERE automation_id=?', source);
  await h.flush();
  expect(seen[2]?.legacyCause).toBe(true);
  expect(seen[2]?.effectKey).toBeUndefined();
});

it('derives manual paths from a scoped request digest when supplied and gives new deliberate entries distinct identities', async () => {
  const seen: AutomationExecution[] = [];
  const h = createEngineHarness({
    javascript: {
      run: async (execution) => {
        seen.push(execution);
        return { output: null };
      },
    },
  });
  const id = await h.publish(
    graph(
      [
        entry,
        seq('s', [
          { type: 'javascript', id: 'manual', inputs: {}, outputs: [], code: 'return null' },
        ]),
      ],
      [edge('root', 's')],
    ),
    { reentry: 'multiple' },
  );
  const contact = h.contact();
  const enroll = async (digest?: string) => {
    await h.engine.enrollContact({
      id,
      data: { contact_id: contact, node_id: 's' },
      ...(digest !== undefined ? { idempotencyDigest: digest } : {}),
    });
    await h.flush();
  };
  await enroll('actor-scoped-request');
  rewindEvent(h);
  await enroll('actor-scoped-request');
  await enroll();
  await enroll();
  expect(seen).toHaveLength(4);
  expect(seen[0]?.effectKey).toBe(seen[1]?.effectKey);
  expect(seen[0]?.key).not.toBe(seen[1]?.key);
  expect(new Set(seen.map((s) => s.effectKey)).size).toBe(3);
});

it('erases earlier HTTP responses when one branch is cancelled while another branch is waiting', async () => {
  let begin!: () => void, finish!: (response: Response) => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  let calls = 0;
  const h = createEngineHarness();
  h.setFetch(async () => {
    if (++calls === 1) return new Response('FIRST-PRIVATE');
    begin();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await h.authorizeHttp(url, 'POST');
  const sequence = seq('post', [
    ...http.steps,
    { type: 'http_request', id: 'second', url, method: 'POST', payload: 'none' },
  ]);
  const id = await h.publish(
    graph(
      [
        entry,
        sequence,
        seq('wait', [{ id: 'delay', type: 'delay', duration: { amount: 1, unit: 'days' } }]),
      ],
      [edge('root', 'post'), edge('root', 'wait')],
    ),
  );
  const contact = h.contact();
  await h.engine.triggerApiGoal({
    callName: 'purchase',
    data: { contact_id: contact, event_id: 'cancel-branch' },
  });
  const execution = h.flush();
  await started;
  expect(h.db.all('SELECT 1 FROM eng_http_calls WHERE sealed_response IS NOT NULL')).toHaveLength(
    1,
  );
  h.engine.removeFromSequence(contact, id, 'post', 'external');
  finish(new Response('SECOND-PRIVATE'));
  await execution;
  expect(h.db.all('SELECT sealed_response FROM eng_http_calls')).toEqual([
    { sealed_response: null },
    { sealed_response: null },
  ]);
  expect(h.db.all('SELECT status FROM eng_enrollments')).toEqual([{ status: 'active' }]);
  expect(h.fetchCalls).toHaveLength(2);
});
