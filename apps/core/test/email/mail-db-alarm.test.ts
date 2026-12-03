import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { MailDb } from '../../src/email/mail-db';
import type { Env } from '../../src/env';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: DurableObjectState,
      readonly env: Env,
    ) {}
  },
}));

it('leaves the alarm unchanged when checking template references', async () => {
  const db = new DatabaseSync(':memory:');
  let ready: Promise<unknown> | undefined;
  let alarm: number | null = null;
  const setAlarm = vi.fn(async (at: number) => {
    alarm = at;
  });
  const state = {
    storage: {
      sql: {
        exec(query: string, ...params: SQLInputValue[]) {
          const rows = db.prepare(query).all(...params);
          return { toArray: () => rows };
        },
      },
      transactionSync<T>(fn: () => T): T {
        db.exec('BEGIN');
        try {
          const value = fn();
          db.exec('COMMIT');
          return value;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      getAlarm: async () => alarm,
      setAlarm,
    },
    blockConcurrencyWhile(fn: () => Promise<unknown>) {
      ready = fn();
    },
  };
  try {
    const mail = new MailDb(
      state as unknown as DurableObjectState,
      { ENVIRONMENT: 'dev', EMAIL_TOKEN_SECRET: 'synthetic-mail-alarm-secret' } as Env,
    );
    await ready;
    const template = await mail.mail('t_acme', 'templates.create', {
      name: 'Alarm fixture',
      subject: 'Fixture',
      body: { type: 'doc' },
      createdBy: null,
    });
    expect(template).toMatchObject({ ok: true, value: { id: expect.any(String) } });
    if (!template.ok) throw new Error('Failed to create a template fixture');
    const { id } = template.value as { id: string };
    db.prepare(
      'INSERT INTO mail_outbox (id, type, payload, actor_type, occurred_at) VALUES (?, ?, ?, ?, ?)',
    ).run('fixture-event', 'email.sent', '{}', 'system', Date.now());

    expect(await mail.mail('t_acme', 'templates.existing', { ids: [id] })).toEqual({
      ok: true,
      value: [id],
    });
    expect(setAlarm).not.toHaveBeenCalled();
    alarm = Date.now() + 60_000;
    const existing = alarm;
    await mail.mail('t_acme', 'templates.existing', { ids: [id] });
    expect(alarm).toBe(existing);

    await mail.mail('t_acme', 'templates.update', { id, data: { name: 'Updated fixture' } });
    expect(setAlarm).toHaveBeenCalledTimes(1);
    alarm = null;
    await mail.mail('t_acme', 'send.process', { batch: [] });
    expect(setAlarm).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});
