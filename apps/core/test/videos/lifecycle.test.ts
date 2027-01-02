import type { PublicCacheChange } from '@amable/api-types';
import { ulid } from 'ulid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeVideos, type ArchiveDeps } from '../../src/archive/scheduler';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import type { Env } from '../../src/env';
import { formsGatewayHandlers } from '../../src/forms/gateway';
import { overrideFormsRuntime } from '../../src/forms/runtime';
import { consumeVideoEvents } from '../../src/videos/consumer';
import type { VideoEventsMessage } from '../../src/videos/ingest';
import { viewerHash } from '../../src/videos/model';
import { FakeDos, FakeR2 } from '../backup/helpers';
import { createTestTenant, outbox, type TestTenant } from '../crm/helpers';
import {
  collectWaits,
  gatewayCtx,
  inspectableTenantDb,
  leadDefinition,
  useFormsFakes,
} from '../forms/helpers';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import {
  button,
  contact,
  newVideo,
  queuedVersion,
  readyVersion,
  versionFolder,
  viewing,
} from './helpers';

const DAY = 86_400_000;
const HOUR = 3_600_000;

afterEach(() => {
  overrideFormsRuntime(null);
  vi.restoreAllMocks();
});

const rows = (t: TestTenant, table: string, where = '1 = 1', ...params: string[]) =>
  t.db.all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE ${where}`, ...params);

describe('queue of the viewing events', () => {
  let tenants: ReturnType<typeof inspectableTenantDb>;
  let broken: Set<string>;
  /** Writes asked, one per workspace. */
  let writes: string[];
  let woken: string[];
  let env: Env;

  beforeEach(() => {
    tenants = inspectableTenantDb();
    broken = new Set();
    writes = [];
    woken = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    env = {
      TENANT_DB: {
        idFromName: (name: string) => name,
        get: (id: never) => {
          writes.push(id);
          if (broken.has(id)) return { crm: () => Promise.reject(new Error('unreachable')) };
          return tenants.namespace.get(id);
        },
      },
      ENGINE: {
        idFromName: (name: string) => name,
        get: (id: string) => ({
          kick: (tenantId: string) => {
            expect(tenantId).toBe(id);
            woken.push(id);
            return broken.has('engine') ? Promise.reject(new Error('down')) : Promise.resolve();
          },
        }),
      },
    } as unknown as Env;
  });

  const queued = (body: unknown, attempts = 1) => ({
    body,
    attempts,
    ack: vi.fn(),
    retry: vi.fn(),
  });
  const consume = (...messages: Array<ReturnType<typeof queued>>) =>
    consumeVideoEvents(
      { queue: 'events-rollup', messages } as unknown as MessageBatch<unknown>,
      env,
    );
  const plays = (tenantId: string) =>
    rows(tenants.tenant(tenantId), 'video_stats_daily').map((row) => row['plays']);
  const play = (tenantId: string, embedId: string, extra: Partial<VideoEventsMessage> = {}) =>
    queued({ ...viewing(embedId, [{ t: 'play', at: 0 }], { tenantId }), ...extra });

  it('one write per workspace; wakes the engine only of who has something to start', async () => {
    const a = newVideo(tenants.tenant('t_a'));
    const b = newVideo(tenants.tenant('t_b'));
    const ada = contact(tenants.tenant('t_b'), 'Ada', 'ada@example.com');
    const messages = [
      play('t_a', a.embed_id),
      play('t_b', b.embed_id, { viewer: 'v', contact: { id: ada, verified: true } }),
      play('t_a', a.embed_id),
      queued({ type: 'something-else', tenantId: 't_a' }),
      queued(null),
    ];
    await consume(...messages);
    expect(writes).toEqual(['t_a', 't_b']);
    expect([plays('t_a'), plays('t_b')]).toEqual([[2], [1]]);
    expect(woken).toEqual(['t_b']);
    expect(outbox(tenants.tenant('t_b')).map((event) => event.type)).toContain('video.play');
    for (const message of messages) {
      expect(message.ack).toHaveBeenCalledTimes(1);
      expect(message.retry).not.toHaveBeenCalled();
    }
    // The whole batch again: nothing counted, nobody woken.
    await consume(...messages);
    expect([plays('t_a'), plays('t_b')]).toEqual([[2], [1]]);
    expect(woken).toEqual(['t_b']);
  });

  it('a workspace that cannot be reached is tried again, the others are counted', async () => {
    const a = newVideo(tenants.tenant('t_a'));
    const b = newVideo(tenants.tenant('t_b'));
    broken.add('t_a');
    const lost = play('t_a', a.embed_id);
    const fine = play('t_b', b.embed_id);
    await consume(lost, fine);
    expect(lost.ack).not.toHaveBeenCalled();
    expect(lost.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(fine.ack).toHaveBeenCalledTimes(1);
    expect(fine.retry).not.toHaveBeenCalled();
    expect(plays('t_b')).toEqual([1]);
    broken.delete('t_a');
    await consume({ ...lost, attempts: 2 });
    expect(plays('t_a')).toEqual([1]);
  });

  it('the last attempt is reported after the other workspaces are counted', async () => {
    const a = newVideo(tenants.tenant('t_a'));
    const b = newVideo(tenants.tenant('t_b'));
    broken.add('t_a');
    const fine = play('t_b', b.embed_id);
    await expect(consume({ ...play('t_a', a.embed_id), attempts: 4 }, fine)).rejects.toThrow(
      'unreachable',
    );
    expect(fine.ack).toHaveBeenCalledTimes(1);
    expect(plays('t_b')).toEqual([1]);
  });

  it('an engine that does not answer loses nothing', async () => {
    const t = tenants.tenant('t_a');
    const a = newVideo(t);
    const ada = contact(t, 'Ada', 'ada@example.com');
    broken.add('engine');
    const message = play('t_a', a.embed_id, { viewer: 'v', contact: { id: ada, verified: true } });
    await consume(message);
    expect(woken).toEqual(['t_a']);
    expect(message.ack).toHaveBeenCalledTimes(1);
    expect(message.retry).not.toHaveBeenCalled();
  });
});

describe('a form sent from a video', () => {
  const TENANT = { id: 't_acme', slug: 'acme' };
  const VIEWER = 'viewer-key-of-the-browser-1';
  let h: Harness;
  let t: TestTenant;
  let formId: string;

  beforeEach(async () => {
    h = await createHarness();
    const tenants = inspectableTenantDb();
    h.env.TENANT_DB = tenants.namespace;
    await seedTenant(h, TENANT.slug);
    t = tenants.tenant(TENANT.id);
    useFormsFakes();
    t.op('customFields.create', {
      entity: 'contact',
      data: { key: 'budget', label: 'Budget', type: 'WHOLE_NUMBER' },
    });
    formId = t.op('forms.create', { name: 'Lead', definition: leadDefinition() }).id;
  });

  async function submit(meta: Record<string, unknown>) {
    const waits = collectWaits();
    await formsGatewayHandlers['forms.submit']!(gatewayCtx(h.env, waits.ctx, TENANT), {
      formId,
      payload: {
        values: { first_name: 'Ada', email: 'ada@example.com', news: true },
        tracking: {},
        meta: { page_url: 'https://shop.example/vsl', ...meta },
      },
    });
    await waits.flush();
  }

  it('what this browser watches from now on belongs to the contact', async () => {
    const video = newVideo(t);
    const play = () =>
      t.op('videos.ingest', {
        items: [viewing(video.embed_id, [{ t: 'play', at: 0 }], { viewer, at: t.clock.now })],
      });
    const viewer = await viewerHash(TENANT.id, VIEWER);
    expect(play()).toEqual({ counted: 1, emitted: 0 });
    await submit({ video_viewer: VIEWER });
    const [submission] = rows(t, 'form_submissions');
    expect(submission).toMatchObject({ status: 'processed' });
    const id = String(submission!['contact_id']);
    expect(rows(t, 'video_viewers')).toEqual([
      expect.objectContaining({ viewer, contact_id: id, verified: 1 }),
    ]);
    // The key of the browser is never stored as it is.
    expect(JSON.stringify(rows(t, 'video_viewers'))).not.toContain(VIEWER);
    expect(play()).toEqual({ counted: 1, emitted: 1 });
    expect(rows(t, 'crm_activities', `type LIKE 'video.%'`)).toEqual([
      expect.objectContaining({ contact_id: id, type: 'video.play' }),
    ]);
  });

  it('sent from elsewhere links nobody', async () => {
    await submit({});
    expect(rows(t, 'form_submissions')).toEqual([expect.objectContaining({ status: 'processed' })]);
    expect(rows(t, 'video_viewers')).toEqual([]);
  });
});

describe('contacts merged and erased', () => {
  let t: TestTenant;
  let video: ReturnType<typeof newVideo>;
  const visit = (viewer: string, contactId: string | null, at = t.clock.now) =>
    t.op('videos.ingest', {
      items: [
        viewing(video.embed_id, [{ t: 'play', at: 0 }], {
          at,
          viewer,
          contact: contactId === null ? null : { id: contactId, verified: true },
        }),
      ],
    });
  const links = () =>
    Object.fromEntries(rows(t, 'video_viewers').map((row) => [row['viewer'], row['contact_id']]));

  beforeEach(() => {
    t = createTestTenant();
    video = newVideo(t);
  });

  it('a merge moves the browsers, and what was seen today does not start twice', () => {
    const ada = contact(t, 'Ada', 'ada@example.com');
    const bob = contact(t, 'Bob', 'bob@example.com');
    const cleo = contact(t, 'Cleo', 'cleo@example.com');
    visit('a', ada);
    visit('b', bob);
    visit('c', cleo);
    t.op('contacts.merge', { targetId: bob, sourceIds: [ada] });
    expect(links()).toEqual({ a: bob, b: bob, c: cleo });
    expect(
      rows(t, 'video_contact_events')
        .map((row) => row['contact_id'])
        .sort(),
    ).toEqual([bob, cleo].sort());
    expect(visit('a', null)).toEqual({ counted: 1, emitted: 0 });
    expect(visit('a', null, t.clock.now + DAY)).toEqual({ counted: 1, emitted: 1 });
    expect(rows(t, 'crm_activities', `type = 'video.play' AND contact_id = ?`, ada)).toEqual([]);
  });

  it('an erasure forgets the browsers of that person only; the totals stay', () => {
    const ada = contact(t, 'Ada', 'ada@example.com');
    const bob = contact(t, 'Bob', 'bob@example.com');
    visit('a', ada);
    visit('b', bob);
    t.op('contacts.erase', { contactId: ada });
    expect(links()).toEqual({ b: bob });
    expect(rows(t, 'video_contact_events').map((row) => row['contact_id'])).toEqual([bob]);
    expect(rows(t, 'video_stats_daily')).toEqual([
      expect.objectContaining({ plays: 2, viewers: 2 }),
    ]);
    expect(visit('a', null)).toEqual({ counted: 1, emitted: 0 });
    for (const table of ['video_viewers', 'video_contact_events', 'video_breakdown_daily']) {
      expect(JSON.stringify(rows(t, table)), table).not.toContain(ada);
    }
  });
});

describe('purge', () => {
  const TENANT = 'tenant_acme';
  let r2: FakeR2;
  let t: TestTenant;
  let now: number;
  let deps: ArchiveDeps;

  beforeEach(() => {
    r2 = new FakeR2();
    const dos = new FakeDos();
    t = dos.get(TENANT).crm;
    now = t.clock.now;
    deps = {
      bucket: r2.asBucket(),
      db: {} as D1Database,
      stub: (tenantId, db) => dos.archiveStub(tenantId, db, () => now),
      now: () => now,
    };
  });

  const purge = (expired: () => boolean = () => false) => purgeVideos(deps, TENANT, now, expired);
  const folder = (id: string) => versionFolder(TENANT, id);
  const keys = (id?: string) =>
    [...r2.objects.keys()].filter((key) => id === undefined || key.startsWith(folder(id))).sort();
  /** A version online with its files on the storage. */
  async function stored(videoId: string) {
    const version = readyVersion(t, videoId, { tenantId: TENANT });
    for (const file of [
      'source.mp4',
      `hls/${version.jobId}/master.m3u8`,
      `hls/${version.jobId}/0.ts`,
    ]) {
      await r2.put(folder(version.id) + file, 'x');
    }
    return version;
  }
  const watched = (embedId: string, source: string, at: number) =>
    t.op('videos.ingest', {
      items: [
        viewing(
          embedId,
          [
            { t: 'load' },
            { t: 'play', at: 0 },
            { t: 'progress', s: 5, m: 0, steps: [[0, 1]], muted_steps: [] },
          ],
          {
            tenantId: TENANT,
            viewer: 'v',
            source,
            at,
          },
        ),
      ],
    });
  const captions = (id: string) =>
    t.op('videos.captions.put', {
      id,
      locale: 'it',
      data: { label: 'Italiano', content: 'WEBVTT\n\n00:01.000 --> 00:02.000\nCiao' },
    });

  it('30 days after the deletion rows and files go, those of the other videos never', async () => {
    const doomed = newVideo(t, { ctas: [button(3)] }, 'Doomed');
    const live = newVideo(t, { ctas: [button(3)] }, 'Live');
    const gone = await stored(doomed.id);
    const kept = await stored(live.id);
    // Same bucket, other owners.
    const foreign = [
      `tenants/${TENANT}/courses/videos/${gone.id}/source.mp4`,
      `tenants/other/videos/${gone.id}/source.mp4`,
      `tenants/${TENANT}/videos/${gone.id}X/source.mp4`,
    ];
    for (const key of foreign) await r2.put(key, 'x');
    for (const [video, version] of [
      [doomed, gone],
      [live, kept],
    ] as const) {
      captions(video.id);
      watched(video.embed_id, version.id, t.clock.now);
    }
    const files = keys(kept.id);
    t.op('videos.delete', { id: doomed.id });

    now = t.clock.now + 30 * DAY - HOUR;
    expect(await purge()).toBe(true);
    expect(keys(gone.id)).toHaveLength(3);
    t.op('videos.restore', { id: doomed.id });
    expect(t.op('videos.get', { id: doomed.id })).toMatchObject({ status: 'ready' });
    t.op('videos.delete', { id: doomed.id });

    now = t.clock.now + 30 * DAY + HOUR;
    // From here on the files may be going: it does not come back without them.
    t.clock.now = now;
    expect(() => t.op('videos.restore', { id: doomed.id })).toThrow(/not found/i);
    expect(await purge()).toBe(true);
    expect(keys(gone.id)).toEqual([]);
    expect(keys()).toEqual([...files, ...foreign].sort());
    for (const table of [
      'videos',
      'video_sources',
      'video_captions',
      'video_stats_daily',
      'video_retention_daily',
      'video_breakdown_daily',
    ]) {
      const column = table === 'videos' ? 'id' : 'video_id';
      expect(rows(t, table, `${column} = ?`, doomed.id), table).toEqual([]);
      expect(rows(t, table, `${column} = ?`, live.id).length, table).toBeGreaterThan(0);
    }
    expect(t.op('videos.get', { id: live.id })).toMatchObject({ source: { id: kept.id } });
  });

  it('a replaced version goes 48 hours after the switch, the one online stays', async () => {
    const video = newVideo(t);
    const first = await stored(video.id);
    t.clock.now += HOUR;
    const second = await stored(video.id);
    const switchedAt = t.clock.now;
    now = switchedAt + 48 * HOUR - 1000;
    await purge();
    expect(keys(first.id)).toHaveLength(3);
    now = switchedAt + 48 * HOUR + 1000;
    expect(await purge()).toBe(true);
    expect(keys(first.id)).toEqual([]);
    expect(keys(second.id)).toHaveLength(3);
    // The statistics still show when the file was replaced.
    expect(t.op('videos.stats', { id: video.id, days: 30 }).replaced_at).toHaveLength(1);
    expect(t.op('videos.delivery', { embed_id: video.embed_id })).toMatchObject({
      source: { id: second.id },
    });
    // Nothing left to do: a second pass deletes nothing.
    const before = keys();
    expect(await purge()).toBe(true);
    expect(keys()).toEqual(before);
  });

  it('a cancelled version goes with its files, the pending one stays', async () => {
    const video = newVideo(t);
    const dropped = queuedVersion(t, video.id, TENANT);
    await r2.put(`${folder(dropped)}source.mp4`, 'x');
    t.op('videos.sources.deletePending', { video_id: video.id });
    const pending = queuedVersion(t, video.id, TENANT);
    await r2.put(`${folder(pending)}source.mp4`, 'x');
    now = t.clock.now + 49 * HOUR;
    await purge();
    expect(keys()).toEqual([`${folder(pending)}source.mp4`]);
    expect(rows(t, 'video_sources').map((row) => row['id'])).toEqual([pending]);
  });

  it('cut short by the time of the job, it resumes and no row goes before its files', async () => {
    const video = newVideo(t);
    const version = await stored(video.id);
    for (let i = 0; i < 2500; i += 1)
      await r2.put(`${folder(version.id)}hls/Y/${String(i)}.ts`, 'x');
    t.op('videos.delete', { id: video.id });
    now = t.clock.now + 31 * DAY;
    let calls = 0;
    expect(await purge(() => (calls += 1) > 2)).toBe(false);
    expect(keys(version.id).length).toBeGreaterThan(0);
    expect(rows(t, 'video_sources')).toHaveLength(1);
    expect(rows(t, 'videos')).toHaveLength(1);
    expect(await purge()).toBe(true);
    expect(keys()).toEqual([]);
    expect(rows(t, 'videos')).toEqual([]);
  });

  it('files of earlier processings go, those of the one online stay', async () => {
    const video = newVideo(t);
    const id = queuedVersion(t, video.id, TENANT);
    const [failed, good] = [ulid(t.clock.now - 2000), ulid(t.clock.now - 1000)];
    const start = (job_id: string) => t.op('videos.sources.start', { id, job_id }, SYSTEM_ACTOR);
    start(failed);
    await r2.put(`${folder(id)}hls/${failed}/0.ts`, 'x');
    t.op(
      'videos.sources.fail',
      { id, job_id: failed, error: 'retry', final: false, counted: true },
      SYSTEM_ACTOR,
    );
    start(good);
    await r2.put(`${folder(id)}hls/${good}/0.ts`, 'x');
    t.op(
      'videos.sources.complete',
      { id, job_id: good, duration_s: 9, width: 2, height: 2, renditions: [], poster_file: null },
      SYSTEM_ACTOR,
    );
    await r2.put(`${folder(id)}source.mp4`, 'x');
    now = t.clock.now + HOUR;
    expect(await purge()).toBe(true);
    expect(keys()).toEqual([`${folder(id)}hls/${good}/0.ts`, `${folder(id)}source.mp4`].sort());
  });

  it('an upload never completed is given up after a week, one just started is not', async () => {
    const video = newVideo(t);
    const begin = () => {
      const id = ulid();
      t.op('videos.sources.createUpload', {
        id,
        video_id: video.id,
        source_key: `${folder(id)}source.mp4`,
        source_filename: 'a.mp4',
        source_size: 10,
      });
      return id;
    };
    const id = begin();
    now = t.clock.now + 6 * DAY;
    await purge();
    expect(t.op('videos.get', { id: video.id }).pending).toMatchObject({ id, status: 'uploading' });
    now = t.clock.now + 8 * DAY;
    await purge();
    expect(t.op('videos.get', { id: video.id })).toMatchObject({
      status: 'failed',
      pending: { id, status: 'failed', error: 'The upload was never completed.' },
    });
  });

  it('what is only kept to compare goes after a few days, the statistics stay', async () => {
    const video = newVideo(t);
    const ada = contact(t, 'Ada', 'ada@example.com');
    t.op('videos.ingest', {
      items: [
        viewing(video.embed_id, [{ t: 'play', at: 0 }], {
          tenantId: TENANT,
          viewer: 'v',
          at: t.clock.now,
          contact: { id: ada, verified: true },
        }),
      ],
    });
    const compared = ['video_batches', 'video_viewers_daily', 'video_contact_events'];
    now = t.clock.now + 2 * DAY;
    await purge();
    for (const table of compared) expect(rows(t, table), table).toHaveLength(1);
    now = t.clock.now + 6 * DAY;
    await purge();
    for (const table of compared) expect(rows(t, table), table).toEqual([]);
    expect(rows(t, 'video_stats_daily')).toHaveLength(1);
    expect(rows(t, 'video_viewers')).toHaveLength(1);
    now = t.clock.now + 401 * DAY;
    await purge();
    expect(rows(t, 'video_viewers')).toEqual([]);
  });

  it('a browser still seen now and then is remembered', async () => {
    const video = newVideo(t);
    const ada = contact(t, 'Ada', 'ada@example.com');
    const seen = (known: boolean) =>
      t.op('videos.ingest', {
        items: [
          viewing(video.embed_id, [{ t: 'load' }], {
            tenantId: TENANT,
            viewer: 'v',
            at: t.clock.now,
            ...(known ? { contact: { id: ada, verified: true } } : {}),
          }),
        ],
      });
    seen(true);
    t.clock.now += 300 * DAY;
    seen(false);
    now = t.clock.now + 200 * DAY;
    await purge();
    expect(rows(t, 'video_viewers')).toMatchObject([{ viewer: 'v', contact_id: ada }]);
  });

  it('a video deleted for good leaves its galleries, which can still be saved', async () => {
    const [first, doomed, last] = ['First', 'Doomed', 'Last'].map((name) => newVideo(t, {}, name));
    const items = [first, doomed, last].map((video) => ({ video_id: video?.id ?? '', title: '' }));
    const { id } = t.op('videos.galleries.create', { name: 'All', layout: 'grid', items });
    t.op('videos.delete', { id: doomed?.id ?? '' });
    now = t.clock.now + 31 * DAY;
    await purge();
    const gallery = t.op('videos.galleries.get', { id });
    expect(gallery.items).toEqual([items[0], items[2]]);
    expect(
      t.op('videos.galleries.update', { id, data: { items: gallery.items } }).items,
    ).toHaveLength(2);
  });

  it('templates and galleries deleted more than 30 days ago go, the others stay', async () => {
    const template = (name: string) => t.op('videos.templates.create', { name }).id;
    const gallery = (name: string) =>
      t.op('videos.galleries.create', { name, layout: 'grid', items: [] }).id;
    const old = [template('Old'), gallery('Old')] as const;
    const live = [template('Live'), gallery('Live')] as const;
    t.op('videos.templates.delete', { id: old[0] });
    t.op('videos.galleries.delete', { id: old[1] });
    now = t.clock.now + 29 * DAY;
    await purge();
    expect([rows(t, 'video_templates').length, rows(t, 'video_galleries').length]).toEqual([2, 2]);
    now = t.clock.now + 31 * DAY;
    await purge();
    expect(rows(t, 'video_templates').map((row) => row['id'])).toEqual([live[0]]);
    expect(rows(t, 'video_galleries').map((row) => row['id'])).toEqual([live[1]]);
  });
});

describe('copies at the edge', () => {
  const BASE = '/api/v2/t/acme';
  let h: Harness;
  let owner: TestClient;
  let told: Array<{ site: string; change: PublicCacheChange }>;

  beforeEach(async () => {
    h = await createHarness();
    h.env.TENANT_DB = inspectableTenantDb().namespace;
    told = [];
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get: (site: string) => ({
        refreshPublicCache: (change: PublicCacheChange) => {
          told.push({ site, change });
          return Promise.resolve(true);
        },
      }),
    } as unknown as NonNullable<Env['ANALYTICS']>;
    const { id } = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'owner@acme.test' });
    await addMember(h, user.id, id, 'owner');
    owner = await login(h, user.email);
  });

  /** Tags renewed by what `run` does. */
  async function purged(run: () => Promise<{ status: number }>): Promise<string[]> {
    told = [];
    expect((await run()).status).toBeLessThan(300);
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const { site, change } of told) {
      expect(site).toBe('tenant:t_acme');
      expect(change.warm).toEqual([]);
    }
    return told.flatMap(({ change }) => change.purge);
  }

  it('each change a visitor sees renews the copies of that video or gallery, and only it', async () => {
    const make = async (path: string, body: unknown) =>
      (await owner.post(`${BASE}/${path}`, body)).body as { id: string; embed_id: string };
    const video = await make('videos', { name: 'Launch' });
    const template = await make('videoTemplates', { name: 'Dark' });
    const path = `${BASE}/videos/${video.id}`;
    const tag = [`video:${video.embed_id}`];
    const vtt = { label: 'Italiano', content: 'WEBVTT\n\n00:01.000 --> 00:02.000\nCiao' };
    const steps: Array<[string, () => Promise<{ status: number }>]> = [
      ['settings', () => owner.patch(path, { definition: { ctas: [button(3)] } })],
      ['template', () => owner.post(`${path}/apply-template`, { template_id: template.id })],
      ['captions', () => owner.request('PUT', `${path}/captions/it`, vtt)],
      ['captions removed', () => owner.delete(`${path}/captions/it`)],
      ['deleted', () => owner.delete(path)],
      ['restored', () => owner.post(`${path}/restore`)],
    ];
    for (const [name, run] of steps) expect(await purged(run), name).toEqual(tag);

    const gallery = await make('videoGalleries', { name: 'All', items: [{ video_id: video.id }] });
    const galleryPath = `${BASE}/videoGalleries/${gallery.id}`;
    for (const run of [
      () => owner.patch(galleryPath, { layout: 'playlist' }),
      () => owner.delete(galleryPath),
    ]) {
      expect(await purged(run)).toEqual([`video:${gallery.embed_id}`]);
    }
  });

  it('what no visitor sees renews nothing', async () => {
    const quiet: Array<() => Promise<{ status: number }>> = [
      () => owner.post(`${BASE}/videos`, { name: 'Launch' }),
      () => owner.post(`${BASE}/videoFolders`, { name: 'Sales' }),
      () => owner.post(`${BASE}/videoTemplates`, { name: 'Dark' }),
      () => owner.patch(`${BASE}/videoSettings`, { trust_email_param: true }),
      () => owner.get(`${BASE}/videos`),
    ];
    for (const run of quiet) expect(await purged(run)).toEqual([]);
  });
});
