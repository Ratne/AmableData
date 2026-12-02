import { describe, expect, it } from 'vitest';
import { EditLock, LOCK_GRACE_MS } from '../../src/edit-lock/lock';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { mcpClient } from '../mcp/helpers';

const ada = { connId: 'c1', userId: 'u_ada', userName: 'Ada' };
const bob = { connId: 'c2', userId: 'u_bob', userName: 'Bob' };
const eve = { connId: 'c3', userId: 'u_eve', userName: 'Eve' };

describe('edit lock', () => {
  it('lets the editor save while its API key waits on REST and MCP', async () => {
    const h = await createHarness();
    const sessions = fakeEditSessions();
    h.env.EDIT_SESSION = sessions.namespace;
    h.env.TENANT_DB = fakeTenantDbNamespace();
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'edit-owner@example.test', name: 'Ada' });
    await addMember(h, user.id, tenant.id, 'owner');
    const editor = await login(h, user.email);
    await stepUp(h, editor);
    const issued = await editor.post('/api/t/acme/api-keys', {
      name: 'Edit lock fixture',
      scopes: ['pages:read', 'pages:write'],
    });
    expect(issued.status).toBe(201);
    const key = String(issued.body['key']);
    const headers = { authorization: `Bearer ${key}` };
    const api = h.client();
    const pages = '/api/v2/t/acme/pages';
    const created = await editor.post(pages, { title: 'Edit lock', path: '/edit-lock' });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const path = `${pages}/${id}`;
    const lockName = `${tenant.id}:${id}`;
    sessions.hold(lockName, user.id, 'Ada');
    const document = { editorKind: 'canvas', body: [] };
    const args = { document, base_revision: 1 };
    expect((await api.get(`${path}/lock/status`, headers)).body).toMatchObject({
      role: 'waiting',
      holder: { user_name: 'Ada', since: expect.any(Number) },
    });
    expect((await editor.get(`${path}/lock/status`)).body).toMatchObject({ role: 'holder' });
    expect(await api.request('PUT', `${path}/draft`, args, headers)).toMatchObject({
      status: 423,
      body: { error: 'locked', holder: { user_name: 'Ada', since: expect.any(Number) } },
    });
    const { client, connect } = mcpClient(h, key, '2026');
    try {
      await connect();
      const result = await client.callTool({ name: 'save_page_draft', arguments: { id, ...args } });
      expect(result.isError).toBe(true);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected a text tool error');
      expect(JSON.parse(content.text)).toMatchObject({
        status: 423,
        error: 'locked',
        holder: { user_name: 'Ada' },
        message: expect.stringMatching(/stop.*try again later/i),
      });
    } finally {
      await client.close();
    }
    sessions.hold(lockName, user.id, user.email);
    expect(await api.request('PUT', `${path}/draft`, args, headers)).toMatchObject({
      status: 423,
      body: {
        error: 'locked',
        holder: { user_name: 'Workspace member', since: expect.any(Number) },
      },
    });
    expect(await editor.request('PUT', `${path}/draft`, args)).toMatchObject({
      status: 200,
      body: { draft_revision: 2 },
    });
    sessions.release(lockName);
    expect(
      await api.request('PUT', `${path}/draft`, { ...args, base_revision: 2 }, headers),
    ).toMatchObject({ status: 200, body: { draft_revision: 3 } });
  }, 15_000);

  it('gives the lock to the first comer and queues the others FIFO', () => {
    const lock = new EditLock();
    lock.join(ada, 1000);
    lock.join(bob, 1001);
    lock.join(eve, 1002);
    expect(lock.stateFor('c1')).toEqual({
      type: 'state',
      holder: { user_id: 'u_ada', user_name: 'Ada', since: 1000 },
      role: 'holder',
      waiting: 2,
    });
    expect(lock.stateFor('c2').role).toBe('waiting');
    expect(lock.holds('u_ada')).toBe(true);
    expect(lock.holds('u_bob')).toBe(false);
  });

  it('promotes the next waiter on release and drops leaving waiters', () => {
    const lock = new EditLock();
    lock.join(ada, 0);
    lock.join(bob, 1);
    lock.join(eve, 2);
    expect(lock.leave('c2', 3)).toBe(true);
    expect(lock.leave('c1', 4)).toBe(true);
    expect(lock.stateFor('c3')).toMatchObject({ role: 'holder', holder: { user_id: 'u_eve', since: 4 }, waiting: 0 });
    expect(lock.leave('c3', 5)).toBe(true);
    expect(lock.holder).toBeNull();
  });

  it('expires a silent holder after the heartbeat grace and keeps a beating one', () => {
    const lock = new EditLock();
    lock.join(ada, 0);
    lock.join(bob, 0);
    lock.heartbeat('c2', LOCK_GRACE_MS);
    expect(lock.expire(LOCK_GRACE_MS)).toBe(false);
    expect(lock.expire(LOCK_GRACE_MS + 1)).toBe(true);
    expect(lock.holder?.userId).toBe('u_bob');
    expect(lock.nextExpiry()).toBe(LOCK_GRACE_MS + 1 + LOCK_GRACE_MS + 1);
    lock.heartbeat('c2', 3 * LOCK_GRACE_MS);
    expect(lock.expire(3 * LOCK_GRACE_MS + 10)).toBe(false);
  });

  it('lets a waiter take over; the previous holder waits first in line', () => {
    const lock = new EditLock();
    lock.join(ada, 0);
    lock.join(bob, 1);
    lock.join(eve, 2);
    const result = lock.takeover('c3', 10);
    expect(result).toMatchObject({ changed: true, previous: { userId: 'u_ada' } });
    expect(lock.holder?.userId).toBe('u_eve');
    expect(lock.waiters.map((w) => w.userId)).toEqual(['u_ada', 'u_bob']);
    expect(lock.takeover('c3', 11).changed).toBe(false);
    expect(lock.takeover('unknown', 11).changed).toBe(false);
  });

  it('survives a snapshot round trip (hibernation)', () => {
    const lock = new EditLock();
    lock.join(ada, 0);
    lock.join(bob, 1);
    const restored = new EditLock(JSON.parse(JSON.stringify(lock.snapshot())));
    expect(restored.stateFor('c2')).toEqual(lock.stateFor('c2'));
    expect(restored.stateFor(null, 'u_ada').role).toBe('holder');
  });
});
