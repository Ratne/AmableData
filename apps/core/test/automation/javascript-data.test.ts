import { describe, expect, it } from 'vitest';
import {
  automationGraphSchema,
  type AutomationJson,
  type AutomationGraph,
  type StepOf,
} from '@amable/api-types';
import { createSecretBox } from '@amable/auth/security';
import { TEST_ENCRYPTION_KEY } from './helpers';
import { AutomationPolicyHold } from '../../src/automation/javascript-policy/errors';
import { runAutomationOp } from '../../src/automation/ops';
import { simulateAutomation } from '../../src/automation/simulate';
import { parseEmailSendRequest } from '../../src/email/consumer';
import { validateGraph } from '../../src/automation/validate';
import { DAY, createEngineHarness, edge, goal, graph, seq, tagStep } from './helpers';

const source: StepOf<'javascript'> = {
  type: 'javascript',
  id: 'compute',
  label: 'Calcola',
  code: 'return { score: 42 }',
  inputs: {},
  outputs: [{ path: ['score'], type: 'number' }],
};
const reference = { type: 'output', step_id: source.id, path: ['score'] } as const;
const valueFrom = { ...reference, path: [...reference.path] };
const entry = goal('start', [{ type: 'contact_created' }]);
const consumer: StepOf<'set_field'> = {
  id: 'set',
  type: 'set_field',
  field: 'score_value',
  value: 0,
  value_from: valueFrom,
};

describe('JavaScript graph and execution data', () => {
  it('accepts a source and typed consumer, rejects dangerous path keys', () => {
    const make = (path: string[]) =>
      graph(
        [
          entry,
          seq('s', [
            source,
            {
              ...consumer,
              value_from: { ...valueFrom, path },
            },
          ]),
        ],
        [edge('start', 's')],
      );
    expect(automationGraphSchema.safeParse(make(['score'])).success).toBe(true);
    expect(automationGraphSchema.safeParse(make(['constructor'])).success).toBe(false);
  });

  it('bounds script source in UTF-8 bytes for both BMP and supplementary characters', () => {
    const parse = (code: string) =>
      automationGraphSchema.safeParse(
        graph([entry, seq('s', [{ ...source, code }])], [edge('start', 's')]),
      ).success;
    expect(parse('è'.repeat(32768))).toBe(true);
    expect(parse('è'.repeat(32769))).toBe(false);
    expect(parse('🍋'.repeat(16384))).toBe(true);
    expect(parse('🍋'.repeat(16385))).toBe(false);
  });

  it('rejects future references and sibling-branch dependencies', () => {
    const g = graph(
      [entry, seq('left', [source]), seq('right', [consumer])],
      [edge('start', 'left'), edge('start', 'right')],
    );
    expect(validateGraph(g, {}, { lookup: () => null }).issues.map((i) => i.code)).toContain(
      'output_unavailable',
    );
    const before = graph([entry, seq('s', [consumer, source])], [edge('start', 's')]);
    expect(validateGraph(before, {}, { lookup: () => null }).valid).toBe(false);
  });

  it('preserves encrypted typed results across an eight-day delay and two branches', async () => {
    const h = createEngineHarness({
      javascript: { run: async () => ({ output: { score: 42, private: 'do-not-log' } }) },
    });
    const g: AutomationGraph = graph(
      [
        entry,
        seq('s', [source]),
        seq('write', [
          { id: 'wait', type: 'delay', duration: { amount: 8, unit: 'days' } },
          consumer,
        ]),
        seq('stop', [{ id: 'early', type: 'delay', duration: { amount: 1, unit: 'days' } }]),
      ],
      [edge('start', 's'), edge('s', 'write'), edge('s', 'stop')],
    );
    await h.publish(g);
    const id = h.contact();
    await h.flush();
    const row = h.db.all<{ context_data: string; enrollment_id: string }>(
      `SELECT context_data,enrollment_id FROM eng_tokens WHERE node_id='write'`,
    )[0];
    expect(row?.context_data).toMatch(/^v1\./);
    expect(row?.context_data).not.toContain('do-not-log');
    const box = await createSecretBox(TEST_ENCRYPTION_KEY);
    expect(
      JSON.parse(
        await box.decrypt(
          row!.context_data,
          'automation-data:' + JSON.stringify(['tenant_1', 'branch:' + row!.enrollment_id]),
        ),
      ),
    ).toEqual({ compute: { score: 42 } });
    await h.advance(8 * DAY);
    expect(h.tenant.op('contacts.get', { id }).score_value).toBe(42);
    expect(h.db.all('SELECT 1 FROM eng_tokens WHERE context_data IS NOT NULL')).toHaveLength(0);
    for (const table of ['eng_logs', 'eng_step_runs'])
      expect(JSON.stringify(h.db.all('SELECT * FROM ' + table))).not.toContain('do-not-log');
  });
  it('resolves requested event, contact and literal inputs, including zero and null, and no unselected fields', async () => {
    let received: unknown;
    const h = createEngineHarness({
      javascript: {
        run: async (execution) => {
          received = execution.inputData;
          return { output: 0 };
        },
      },
    });
    const tag = h.tag('Avvio');
    await h.publish(
      graph(
        [
          goal('g', [{ type: 'tag_applied', tag_ids: [tag] }]),
          seq('s', [
            {
              ...source,
              inputs: {
                tag: { type: 'event', field: 'tagId' },
                first: { type: 'contact', field: 'given_name' },
                zero: { type: 'literal', value: 0 },
                empty: { type: 'literal', value: null },
                clock: { type: 'clock' },
                missing: { type: 'event', field: 'amountMinor', fallback: 5 },
              },
              outputs: [{ path: [], type: 'number' }],
            },
          ]),
        ],
        [edge('g', 's')],
      ),
    );
    const id = h.contact('Giulia');
    h.tenant.op('contacts.applyTags', { id, data: { tag_ids: [tag] } });
    await h.flush();
    expect(received).toEqual({
      tag,
      first: 'Giulia',
      zero: 0,
      empty: null,
      clock: new Date(h.clock.now).toISOString(),
      missing: 5,
    });
  });

  it('rejects a sensitive custom field during validation and execution even for an administrator', async () => {
    let calls = 0;
    const h = createEngineHarness({
      javascript: {
        run: async () => {
          calls++;
          return { output: null };
        },
      },
    });
    h.tenant.op('customFields.create', {
      entity: 'contact',
      data: { key: 'private_ref', type: 'TEXT', label: 'Private', sensitive: true },
    });
    const inspected = h.tenant.op('automation.validationData', {
      references: {},
      filters: [],
      mappedCustomFields: [{ key: 'private_ref', path: 'input', node_id: 's' }],
    });
    expect(inspected.filterIssues[0]?.code).toBe('unavailable_input');
    await h.publish(
      graph(
        [
          entry,
          seq('s', [
            {
              ...source,
              inputs: { value: { type: 'contact', field: 'custom.private_ref' } },
              outputs: [],
            },
          ]),
        ],
        [edge('start', 's')],
      ),
    );
    h.tenant.op('contacts.create', {
      given_name: 'Privato',
      custom_fields: { private_ref: 'RESTRICTED-VALUE' },
    });
    await h.flush();
    expect(calls).toBe(0);
    expect(h.db.all('SELECT status FROM eng_tokens')).toEqual([{ status: 'failed' }]);
    expect(JSON.stringify(h.db.all('SELECT * FROM eng_logs'))).not.toContain('RESTRICTED-VALUE');
  });

  it('uses the mixed branch with the first true result and an explicit fallback after a new goal', async () => {
    const h = createEngineHarness({ javascript: { run: async () => ({ output: { score: 42 } }) } });
    const tag = h.tag('Cliente'),
      winner = h.tag('Confermato');
    const g = graph(
      [
        entry,
        seq('s', [source]),
        {
          type: 'decision',
          id: 'd',
          position: { x: 1, y: 1 },
          branches: [
            {
              id: 'ok',
              filter: { type: 'group', op: 'and', conditions: [] },
              when: {
                type: 'group',
                op: 'and',
                conditions: [
                  { ...valueFrom, operator: 'gt', value: 40 },
                  {
                    type: 'group',
                    op: 'or',
                    conditions: [
                      {
                        type: 'contact',
                        filter: {
                          type: 'group',
                          op: 'and',
                          conditions: [
                            {
                              type: 'field',
                              field: 'given_name',
                              operator: 'equals',
                              value: 'Ada',
                            },
                          ],
                        },
                      },
                      { ...valueFrom, operator: 'equals', value: 0 },
                    ],
                  },
                ],
              },
            },
          ],
        },
        seq('yes', [tagStep('apply', winner)]),
        goal('another', [{ type: 'tag_applied', tag_ids: [tag] }]),
        seq('reset', [{ ...consumer, value_from: { ...valueFrom, fallback: 3 } }]),
      ],
      [
        edge('start', 's'),
        edge('s', 'd'),
        edge('d', 'yes', 'ok'),
        edge('yes', 'another'),
        edge('another', 'reset'),
      ],
    );
    await h.publish(g);
    const id = h.contact();
    await h.flush();
    expect(h.tagsOf(id)).toContain(winner);
    h.tenant.op('contacts.applyTags', { id, data: { tag_ids: [tag] } });
    await h.flush();
    expect(h.tenant.op('contacts.get', { id }).score_value).toBe(3);
    const sim = await simulateAutomation({
      graph: g,
      settings: {},
      contact: h.tenant.op('contacts.get', { id }),
      tenantTimeZone: 'UTC',
      now: h.clock.now,
      protectedDates: new Set(),
      step_outputs: { compute: { score: 42 } },
      match: async () => true,
    });
    expect(sim.path.find((entry) => entry.node_id === 'd')?.branch).toBe('ok');
  });

  it('allows an optional output on an edge guarded by is_not_empty, preserving an absent field and zero', async () => {
    for (const n of [undefined, 0]) {
      const h = createEngineHarness({
        javascript: {
          run: async () => ({ output: (n === undefined ? {} : { score: n }) as AutomationJson }),
        },
      });
      const ok = h.tag('Present');
      const g = graph(
        [
          entry,
          seq('s', [{ ...source, outputs: [{ path: ['score'], type: 'number', optional: true }] }]),
          {
            type: 'decision',
            id: 'd',
            position: { x: 1, y: 0 },
            branches: [
              {
                id: 'present',
                filter: { type: 'group', op: 'and', conditions: [] },
                when: { ...valueFrom, operator: 'is_not_empty' },
              },
            ],
          },
          seq('yes', [consumer, tagStep('ok', ok)]),
        ],
        [edge('start', 's'), edge('s', 'd'), edge('d', 'yes', 'present')],
      );
      await h.publish(g);
      const id = h.contact();
      await h.flush();
      expect(h.tagsOf(id).includes(ok)).toBe(n === 0);
    }
  });

  it('holds a step after policy revocation and an uncertain write across republication, ignoring continue_on_error', async () => {
    let reason: 'policy' | 'reconciliation' | null = 'policy';
    const h = createEngineHarness({
      javascript: {
        run: async () => {
          if (reason) throw new AutomationPolicyHold(reason);
          return { output: { score: 42 } };
        },
      },
    });
    const id = await h.publish(
      graph(
        [
          entry,
          seq('s', [
            { ...source, continue_on_error: true },
            { ...consumer, value_from: { ...valueFrom, fallback: 3 } },
          ]),
        ],
        [edge('start', 's')],
      ),
    );
    const contact = h.contact();
    await h.flush();
    const rows = () => h.db.all<{ id: string; status: string }>('SELECT id,status FROM eng_tokens');
    expect(rows()[0]?.status).toBe('policy_hold');
    reason = 'reconciliation';
    expect(h.engine.recheckAutomationPolicy()).toBe(1);
    await h.flush();
    expect(rows()[0]?.status).toBe('reconciliation');
    await h.op('automations.unpublish', { id });
    await h.op('automations.publish', { id });
    await h.flush();
    expect(rows()[0]?.status).toBe('reconciliation');
    expect(h.engine.recheckAutomationPolicy()).toBe(0);
    reason = null;
    expect(h.engine.resumeReconciledCall(rows()[0]!.id + ':0')).toBe(true);
    await h.flush();
    expect(h.tenant.op('contacts.get', { id: contact }).score_value).toBe(42);
  });

  it('cancels a reconciled position without discarding its waiting sibling', async () => {
    const h = createEngineHarness({
      javascript: {
        run: async () => {
          throw new AutomationPolicyHold('reconciliation');
        },
      },
    });
    const waiting = seq('wait', [
      { type: 'delay', id: 'later', duration: { amount: 1, unit: 'days' } },
    ]);
    await h.publish(
      graph([entry, seq('s', [source]), waiting], [edge('start', 's'), edge('start', 'wait')]),
    );
    h.contact();
    await h.flush();
    const id = h.db.all<{ id: string }>(
      "SELECT id FROM eng_tokens WHERE status='reconciliation'",
    )[0]!.id;
    expect(h.engine.cancelReconciledPosition(id + ':1')).toBe(false);
    expect(h.engine.cancelReconciledPosition(id + ':0')).toBe(true);
    expect(h.engine.cancelReconciledPosition(id + ':0')).toBe(false);
    expect(h.db.all('SELECT status FROM eng_enrollments')).toEqual([{ status: 'active' }]);
    await h.advance(DAY);
    expect(h.db.all('SELECT status FROM eng_enrollments')).toEqual([{ status: 'completed' }]);
  });

  it('enforces interactive authorship for replacing or restoring the JavaScript draft', async () => {
    const h = createEngineHarness({ javascript: { run: async () => ({ output: null }) } });
    const g = graph([entry, seq('s', [source])], [edge('start', 's')]);
    const id = await h.publish(g);
    const v = (await h.op('automations.versions', { id }))[0]!.id;
    const actor = { userId: null, interactive: false };
    const denied = await runAutomationOp(h.db, h.engine, actor, 'automations.saveDraft', {
      id,
      data: { revision: 1, graph: graph([entry], []) },
    });
    expect(denied).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(
      await runAutomationOp(h.db, h.engine, actor, 'automations.restoreVersion', {
        id,
        versionId: v,
      }),
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(
      await runAutomationOp(h.db, h.engine, actor, 'automations.publish', { id }),
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('freezes the request body across a retry, captures the HTTP JSON and passes only mapped values to the email queue', async () => {
    const h = createEngineHarness({ javascript: { run: async () => ({ output: null }) } });
    const url = 'https://hooks.example.com/score';
    await h.authorizeHttp(url, 'POST', 86400);
    let attempts = 0;
    h.setFetch(
      async () =>
        new Response(attempts++ ? '{"score":17}' : 'down', { status: attempts === 1 ? 503 : 200 }),
    );
    const g = graph(
      [
        entry,
        seq('s', [
          {
            id: 'http',
            type: 'http_request',
            method: 'POST',
            url,
            capture: 'json',
            outputs: [{ path: ['body', 'score'], type: 'number' }],
          },
          {
            type: 'send_email',
            id: 'mail',
            template_id: 'template',
            inputs: { value: { type: 'output', step_id: 'http', path: ['body', 'score'] } },
          },
        ]),
      ],
      [edge('start', 's')],
    );
    await h.publish(g);
    const id = h.contact();
    await h.flush();
    h.tenant.op('contacts.update', { id, data: { given_name: 'Updated' } });
    await h.advance(60_000);
    expect(h.fetchCalls).toHaveLength(2);
    expect(h.fetchCalls[1]?.init?.body).toBe(h.fetchCalls[0]?.init?.body);
    expect(h.emails[0]?.automationInputs).toEqual({ value: 17 });
    expect(parseEmailSendRequest(h.emails[0])?.automationInputs).toEqual({ value: 17 });
    expect(
      parseEmailSendRequest({ ...h.emails[0], source: { type: 'single', userId: 'user' } }),
    ).toBeNull();
    expect(h.db.all('SELECT sealed_response FROM eng_http_calls')).toEqual([
      { sealed_response: null },
    ]);
  });

  it('minimizes an inline email snapshot to the referenced aliases', async () => {
    const h = createEngineHarness({ javascript: { run: async () => ({ output: null }) } });
    const g = graph(
      [
        entry,
        seq('s', [
          {
            type: 'send_email',
            id: 'mail',
            subject: 'Score {{ inputData.score }}',
            body: {
              type: 'doc',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }],
            },
            inputs: {
              score: { type: 'literal', value: 42 },
              unused: { type: 'literal', value: 'PRIVATE_UNUSED' },
            },
          },
        ]),
      ],
      [edge('start', 's')],
    );
    await h.publish(g);
    h.contact();
    await h.flush();
    expect(h.emails[0]?.automationInputs).toEqual({ score: 42 });
    expect(JSON.stringify(h.emails[0])).not.toContain('PRIVATE_UNUSED');
  });

  it('discards an in-flight script result after manual cancellation', async () => {
    let started!: () => void, finish!: (value: { output: { score: number } }) => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const h = createEngineHarness({
      javascript: {
        run: async () => {
          started();
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      },
    });
    const id = await h.publish(graph([entry, seq('s', [source, consumer])], [edge('start', 's')]));
    const contact = h.contact();
    const pending = h.flush();
    await ready;
    h.engine.removeContact({ id, contactId: contact });
    finish({ output: { score: 99 } });
    await pending;
    expect(h.tenant.op('contacts.get', { id: contact }).score_value).toBe(0);
    expect(h.db.all('SELECT status,context_data,execution_data FROM eng_tokens')).toEqual([
      { status: 'cancelled', context_data: null, execution_data: null },
    ]);
  });
});
