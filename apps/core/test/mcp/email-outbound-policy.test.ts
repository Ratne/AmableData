import { expect, it, vi } from 'vitest';
import { setSetting } from '../../src/email/settings';
import { login } from '../helpers/harness';
import { createEmailMcpHarness } from './email-helpers';

const REMOVE = 'email.delete_suppressions_email';
const RESUME = 'email.post_email_settings_resume';
const ADDRESS = 'suppressed@example.test';

async function setup() {
  const fixture = await createEmailMcpHarness();
  const { world } = fixture;
  await world.op('suppressions.add', { email: ADDRESS, reason: 'manual' });
  setSetting(world.deps, 'suspended_at', String(world.clock.now));
  setSetting(world.deps, 'suspended_reason', 'fixture');
  world.provider.suspended.add('ps_acme');
  return fixture;
}

it('requires outbound to remove an existing suppression through the MCP trio', async () => {
  const { connect, world } = await setup();
  const restricted = await connect(['suppressions:write']);
  const input = { id: REMOVE, path_params: { email: ADDRESS } };
  const writes = vi.spyOn(world.deps.db, 'run');
  const deletions = () =>
    writes.mock.calls.filter(([sql]) => sql.includes('DELETE FROM mail_suppressions'));
  expect(await restricted('call_operation', input)).toMatchObject({
    isError: true,
    data: { error: 'risk_class_disabled', class: 'outbound' },
  });
  expect(await restricted('describe_operation', { id: REMOVE })).toMatchObject({
    data: { available: false },
  });
  expect(
    await restricted('search_operations', { query: REMOVE, include_unavailable: true }),
  ).toMatchObject({
    data: {
      operations: expect.arrayContaining([
        expect.objectContaining({ id: REMOVE, available: false }),
      ]),
    },
  });
  expect((await world.op('suppressions.list', { limit: 10 })).data.map(({ email }) => email)).toEqual([
    ADDRESS,
  ]);
  expect(deletions()).toEqual([]);

  const allowed = await connect(['suppressions:write'], true);
  expect(await allowed('call_operation', input)).toEqual({
    isError: false,
    data: { email: ADDRESS, deleted: true },
  });
  expect(await allowed('call_operation', input)).toMatchObject({
    isError: true,
    data: { status: 404 },
  });
  expect(deletions()).toHaveLength(1);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('requires both admin and outbound to resume sending and retries the authorized call once', async () => {
  const { connect, world } = await setup();
  const resume = vi.spyOn(world.provider, 'resumeTenant');
  const input = { id: RESUME, idempotency_key: 'resume-fixture' };
  const adminOnly = await connect(['settings:manage'], { admin: 'allow' });
  const outboundOnly = await connect(['settings:manage'], true);
  for (const [call, missing] of [
    [adminOnly, 'outbound'],
    [outboundOnly, 'admin'],
  ] as const) {
    expect(await call('call_operation', input)).toMatchObject({
      isError: true,
      data: { error: 'risk_class_disabled', class: missing },
    });
    expect(await call('describe_operation', { id: RESUME })).toMatchObject({
      data: { available: false },
    });
    expect(
      await call('search_operations', { query: RESUME, include_unavailable: true }),
    ).toMatchObject({
      data: { operations: [expect.objectContaining({ id: RESUME, available: false })] },
    });
  }
  expect(resume).not.toHaveBeenCalled();
  expect(world.provider.suspended.has('ps_acme')).toBe(true);
  expect((await world.op('settings.get', {})).suspension).toMatchObject({ suspended: true });

  const allowed = await connect(['settings:manage'], { admin: 'allow', outbound: 'allow' });
  const outcome = await allowed('call_operation', input);
  expect(outcome).toMatchObject({ isError: false, data: { suspension: { suspended: false } } });
  expect(await allowed('call_operation', input)).toEqual(outcome);
  expect(await adminOnly('call_operation', input)).toMatchObject({
    isError: true,
    data: { class: 'outbound' },
  });
  expect(resume.mock.calls).toEqual([['ps_acme']]);
  expect(world.provider.suspended.has('ps_acme')).toBe(false);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('keeps owner session REST behavior for removing a suppression and lifting a suspension', async () => {
  const { h, creator, world } = await setup();
  const owner = await login(h, creator.email);
  const base = '/api/v2/t/acme';
  expect(await owner.delete(`${base}/suppressions/${encodeURIComponent(ADDRESS)}`)).toMatchObject({
    status: 200,
    body: { email: ADDRESS, deleted: true },
  });
  expect(await owner.post(`${base}/email/settings/resume`)).toMatchObject({
    status: 200,
    body: { suspension: { suspended: false } },
  });
  expect(world.provider.suspended.has('ps_acme')).toBe(false);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
