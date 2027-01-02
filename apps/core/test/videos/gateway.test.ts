import type {
  GatewayClientInfo,
  PublicVideoDefinition,
  VideoDelivery,
  VideoEventsBody,
  VideoGalleryPublic,
} from '@amable/api-types';
import { EDGE_GATEWAY_PATH, EDGE_GATEWAY_SIGNATURE_HEADER } from '@amable/api-types';
import { signWebhook } from '@amable/auth/security';
import { signContactToken } from '@amable/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { contactTokenSecrets } from '../../src/analytics/runtime';
import type { Env } from '../../src/env';
import { createGatewayContext, GatewayError } from '../../src/public/context';
import { handleEdgeGateway } from '../../src/public/gateway';
import { videosGatewayHandlers } from '../../src/videos/gateway';
import type { VideoEventsMessage } from '../../src/videos/ingest';
import type { TestTenant } from '../crm/helpers';
import { CLIENT, collectWaits, inspectableTenantDb } from '../forms/helpers';
import { createHarness, seedTenant, type Harness } from '../helpers/harness';
import { button, contact, newVideo, queuedVersion, readyVersion } from './helpers';

const ACME = { id: 't_acme', slug: 'acme', name: 'Tenant acme' };
const HOUR = 3_600_000;
/** What the browser sends; none of it may reach the queue. */
const VIEWER = 'viewer-key-of-the-browser-1';
const IP = '203.0.113.7';

let h: Harness;
let t: TestTenant;
let sent: VideoEventsMessage[];

beforeEach(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  sent = [];
  h.env.EVENTS_ROLLUP = {
    send: (message: VideoEventsMessage) => {
      sent.push(structuredClone(message));
      return Promise.resolve();
    },
  } as unknown as Env['EVENTS_ROLLUP'];
  await seedTenant(h, 'acme');
  t = tenants.tenant(ACME.id);
});

const ctx = (client: Partial<GatewayClientInfo> = {}) =>
  createGatewayContext({
    env: h.env,
    executionCtx: collectWaits().ctx,
    tenant: ACME,
    client: { ...CLIENT, ip: IP, visitorId: null, ...client },
  });
const call = (op: string, input: unknown, client: Partial<GatewayClientInfo> = {}) =>
  videosGatewayHandlers[op]!(ctx(client), input);
const delivery = (embedId: string) =>
  call('videos.delivery', { embedId }) as Promise<VideoDelivery>;
const gallery = (embedId: string) =>
  call('videos.gallery', { embedId }) as Promise<VideoGalleryPublic>;

async function refused(run: Promise<unknown>): Promise<[number, string]> {
  const error: unknown = await run.then(
    () => new Error('the operation was accepted'),
    (reason: unknown) => reason,
  );
  if (!(error instanceof GatewayError)) throw error;
  return [error.status, error.code];
}

const body = (
  identity?: VideoEventsBody['identity'],
  events: VideoEventsBody['events'] = [{ t: 'load' }],
): VideoEventsBody => ({
  v: 1,
  id: 'message-id-0000000001',
  viewer: VIEWER,
  returning: false,
  source: 'version',
  device: 'mobile',
  events,
  ...(identity === undefined ? {} : { identity }),
});

describe('delivery of a video', () => {
  it('404 for an unknown, deleted or badly written id', async () => {
    const video = newVideo(t);
    expect((await delivery(video.embed_id)).name).toBe('Launch');
    expect(await refused(delivery('x'.repeat(21)))).toEqual([404, 'not_found']);
    // The internal id opens nothing.
    expect(await refused(delivery(video.id))).toEqual([400, 'bad_request']);
    expect(await refused(delivery(`${video.embed_id}'`))).toEqual([400, 'bad_request']);
    t.op('videos.delete', { id: video.id });
    expect(await refused(delivery(video.embed_id))).toEqual([404, 'not_found']);
    t.op('videos.restore', { id: video.id });
    expect((await delivery(video.embed_id)).embedId).toBe(video.embed_id);
  });

  it('has no version while the first one is processed, then the one online', async () => {
    const video = newVideo(t, {
      ctas: [button(3, { label: 'SECRET name' })],
      allowed_domains: ['example.com'],
      expiry: { at: '2027-03-01T10:00:00+01:00', mode: 'redirect', url: 'https://x.test/over' },
    });
    queuedVersion(t, video.id);
    expect(await delivery(video.embed_id)).toMatchObject({
      tenantId: ACME.id,
      source: null,
      previous: [],
    });
    const { id, jobId } = readyVersion(t, video.id, { durationS: 42 });
    const facts = await delivery(video.embed_id);
    expect(facts).toMatchObject({
      tenantId: ACME.id,
      embedId: video.embed_id,
      source: { id, jobId, durationS: 42, width: 1280, height: 720, poster: true },
      previous: [],
      captions: [],
      allowedDomains: ['example.com'],
      expiry: {
        at: Date.UTC(2027, 2, 1, 9),
        mode: 'redirect',
        text: '',
        url: 'https://x.test/over',
      },
    });
    const definition: PublicVideoDefinition = facts.definition;
    expect(definition.ctas).toHaveLength(1);
    expect(JSON.stringify(facts)).not.toContain('SECRET');
    expect(JSON.stringify(facts)).not.toContain('source.mp4');
  });

  it('a video limited to some websites also names the connected domains of its workspace', async () => {
    await seedTenant(h, 'beta');
    const domain = (tenantId: string, hostname: string, kind: string, status: string) =>
      h.env.DB.prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES (?, ?, ?, ?, ?, 1)`,
      )
        .bind(hostname, tenantId, hostname, kind, status)
        .run();
    await domain(ACME.id, 'promo.acme.test', 'app', 'verified');
    await domain(ACME.id, 'click.acme.test', 'tracking', 'verified');
    await domain(ACME.id, 'waiting.acme.test', 'app', 'pending');
    await domain('t_beta', 'promo.beta.test', 'app', 'verified');
    const limited = newVideo(t, { allowed_domains: ['example.com'] });
    const facts = await delivery(limited.embed_id);
    expect(facts.allowedDomains).toEqual(['example.com']);
    expect([...facts.ownDomains].sort()).toEqual(['click.acme.test', 'promo.acme.test']);
    // Without limits there is nothing to check.
    const open = await delivery(newVideo(t).embed_id);
    expect([open.allowedDomains, open.ownDomains]).toEqual([[], []]);
  });

  it('captions of a live video, by language', async () => {
    const video = newVideo(t);
    const content = 'WEBVTT\n\n00:01.000 --> 00:02.000\nCiao\n';
    t.op('videos.captions.put', {
      id: video.id,
      locale: 'it',
      data: { label: 'Italiano', content },
    });
    expect((await delivery(video.embed_id)).captions).toEqual([
      { locale: 'it', label: 'Italiano' },
    ]);
    const caption = (locale: string) => call('videos.caption', { embedId: video.embed_id, locale });
    expect(await caption('it')).toEqual({ vtt: content });
    expect(await refused(caption('en'))).toEqual([404, 'not_found']);
    t.op('videos.delete', { id: video.id });
    expect(await refused(caption('it'))).toEqual([404, 'not_found']);
  });

  it('answers the edge through the signed gateway, for the workspace of the address', async () => {
    h.env.EDGE_GATEWAY_SECRET = 'gateway-secret';
    await seedTenant(h, 'beta');
    const video = newVideo(t);
    const ask = async (slug: string) => {
      const envelope = JSON.stringify({
        nonce: crypto.randomUUID(),
        op: 'videos.delivery',
        tenant: { slug },
        client: { ...CLIENT, visitorId: null },
        input: { embedId: video.embed_id },
      });
      const response = await handleEdgeGateway(
        new Request(`https://core${EDGE_GATEWAY_PATH}`, {
          method: 'POST',
          headers: {
            [EDGE_GATEWAY_SIGNATURE_HEADER]: await signWebhook('gateway-secret', envelope),
          },
          body: envelope,
        }),
        h.env,
        collectWaits().ctx,
      );
      return [response.status, await response.json()] as const;
    };
    expect(await ask('acme')).toMatchObject([200, { ok: true, value: { name: 'Launch' } }]);
    expect(await ask('beta')).toMatchObject([404, { ok: false, error: { code: 'not_found' } }]);
  });
});

describe('galleries', () => {
  it('in their order, without what cannot be watched now', async () => {
    const make = (name: string, definition = {}) => {
      const video = newVideo(t, definition, name);
      readyVersion(t, video.id, { durationS: 30 });
      return video;
    };
    const first = make('First');
    const custom = make('Custom', { poster_url: 'https://cdn.example/p.jpg' });
    const deleted = make('Deleted');
    const expired = make('Expired', { expiry: { at: '2020-01-01T00:00:00Z' } });
    const later = make('Later', { expiry: { at: '2999-01-01T00:00:00Z' } });
    const waiting = newVideo(t, {}, 'Waiting');
    queuedVersion(t, waiting.id);
    const { embed_id } = t.op('videos.galleries.create', {
      name: 'Course',
      layout: 'playlist',
      items: [later, deleted, waiting, expired, custom, first].map(({ id, name }) => ({
        video_id: id,
        title: name === 'Later' ? 'Own title' : '',
      })),
    });
    t.op('videos.delete', { id: deleted.id });
    expect(await gallery(embed_id)).toEqual({
      embed_id,
      name: 'Course',
      layout: 'playlist',
      items: [
        {
          embed_id: later.embed_id,
          title: 'Own title',
          duration_s: 30,
          poster: `/vd/acme/${later.embed_id}/poster.jpg`,
        },
        {
          embed_id: custom.embed_id,
          title: 'Custom',
          duration_s: 30,
          poster: 'https://cdn.example/p.jpg',
        },
        {
          embed_id: first.embed_id,
          title: 'First',
          duration_s: 30,
          poster: `/vd/acme/${first.embed_id}/poster.jpg`,
        },
      ],
    });
    t.op('videos.restore', { id: deleted.id });
    expect((await gallery(embed_id)).items.map((item) => item.title)).toEqual([
      'Own title',
      'Deleted',
      'Custom',
      'First',
    ]);
    expect(await refused(gallery('x'.repeat(21)))).toEqual([404, 'not_found']);
    // A video is not a gallery.
    expect(await refused(gallery(first.embed_id))).toEqual([404, 'not_found']);
  });
});

describe('viewing events', () => {
  let embedId: string;
  let ada: string;
  let bob: string;

  beforeEach(() => {
    embedId = newVideo(t).embed_id;
    ada = contact(t, 'Ada', 'ada@example.test');
    bob = contact(t, 'Bob', 'bob@example.test');
  });

  const track = (input: VideoEventsBody, client: Partial<GatewayClientInfo> = {}) =>
    call('videos.track', { embedId, host: 'shop.example', body: input }, client);
  /** Who the message is of, once in the queue. */
  const who = async (
    identity: VideoEventsBody['identity'],
    client: Partial<GatewayClientInfo> = {},
    events?: VideoEventsBody['events'],
  ) => {
    await track(body(identity, events), client);
    return sent.at(-1)!.contact;
  };
  const token = (tenantId: string, contactId: string, at = Date.now()) =>
    signContactToken(contactTokenSecrets(h.env)[0]!, tenantId, contactId, at);

  /** The tracker of the page, where `visitor` is already known as `contactId`. */
  function tracker(known: Record<string, string>, tenantId = ACME.id, source = 'email') {
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        contactsOfVisitors: (ids: string[]) =>
          Promise.resolve(
            name !== `tenant:${tenantId}`
              ? []
              : ids.flatMap((id) =>
                  known[id] === undefined ? [] : [{ visitorId: id, contactId: known[id], source }],
                ),
          ),
      }),
    } as unknown as NonNullable<Env['ANALYTICS']>;
  }

  it('nothing personal reaches the queue', async () => {
    await track(
      body({ email: 'Ada@Example.test', token: 'not-a-token', visitor: 'visitor-of-the-tracker' }, [
        { t: 'load' },
        { t: 'play', at: 3 },
      ]),
      { userAgent: 'Secret Browser', referer: 'https://shop.example/offer?em=ada@example.test' },
    );
    expect(sent).toEqual([
      {
        type: 'video-events',
        tenantId: ACME.id,
        embedId,
        at: expect.any(Number),
        host: 'shop.example',
        viewer: expect.stringMatching(/^[0-9a-f]{64}$/),
        contact: { id: ada, verified: false },
        body: {
          v: 1,
          id: 'message-id-0000000001',
          returning: false,
          source: 'version',
          device: 'mobile',
          events: [{ t: 'load' }, { t: 'play', at: 3 }],
        },
      },
    ]);
    const queued = JSON.stringify(sent);
    for (const secret of [
      VIEWER,
      IP,
      'example.test',
      'not-a-token',
      'visitor-of',
      'Secret Browser',
    ]) {
      expect(queued.toLowerCase(), secret).not.toContain(secret.toLowerCase());
    }
    // Nothing kept in the browser: no viewer at all.
    await track({ ...body(), viewer: null });
    expect(sent[1]).toMatchObject({ viewer: null, contact: null });
  });

  it('the same browser is another viewer in another workspace', async () => {
    await track(body());
    await track(body());
    await videosGatewayHandlers['videos.track']!(
      createGatewayContext({
        env: h.env,
        executionCtx: collectWaits().ctx,
        tenant: { id: 't_beta', slug: 'beta', name: 'Beta' },
        client: { ...CLIENT, visitorId: null },
      }),
      { embedId, host: '', body: body() },
    );
    expect(sent[0]!.viewer).toBe(sent[1]!.viewer);
    expect(sent[2]!.viewer).not.toBe(sent[0]!.viewer);
    expect(sent[2]!.tenantId).toBe('t_beta');
  });

  it('a signed link proves the contact, before the tracker and the address', async () => {
    tracker({ 'visitor-1': bob });
    const signed = await token(ACME.id, ada);
    expect(await who({ token: signed, visitor: 'visitor-1', email: 'bob@example.test' })).toEqual({
      id: ada,
      verified: true,
    });
  });

  it('a link of another workspace, tampered or too old proves nothing', async () => {
    const good = await token(ACME.id, ada);
    const [payload, signature] = [
      good.slice(0, good.lastIndexOf('.')),
      good.slice(good.lastIndexOf('.')),
    ];
    const ofBob = await token(ACME.id, bob);
    for (const bad of [
      await token('t_beta', ada),
      // The payload of Bob with the signature of Ada.
      ofBob.slice(0, ofBob.lastIndexOf('.')) + signature,
      `${payload}${signature.slice(0, -2)}xx`,
      await signContactToken('another-secret', ACME.id, ada),
      await token(ACME.id, ada, Date.now() - 91 * 24 * HOUR),
      '',
    ]) {
      expect(await who({ token: bad }), bad).toBeNull();
      // The weaker proofs still count.
      expect(await who({ token: bad, email: 'bob@example.test' })).toEqual({
        id: bob,
        verified: false,
      });
    }
    expect(await who({ token: good })).toEqual({ id: ada, verified: true });
  });

  it('a visitor known by the tracker is verified, before the address in the URL', async () => {
    tracker({ 'visitor-1': bob, 'visitor-of-cookie': ada });
    const load = { visitor: 'visitor-1', email: 'ada@example.test' };
    expect(await who(load)).toEqual({ id: bob, verified: true });
    // Our own cookie counts more than what the page says.
    expect(await who(load, { visitorId: 'visitor-of-cookie' })).toEqual({
      id: ada,
      verified: true,
    });
    expect(await who({ visitor: 'visitor-unknown' })).toBeNull();
    // Asked only when the player is shown, not at every message.
    expect(await who({ visitor: 'visitor-1' }, {}, [{ t: 'play', at: 0 }])).toBeNull();
    // The tracker of another workspace says nothing here.
    tracker({ 'visitor-1': bob }, 't_beta');
    expect(await who({ visitor: 'visitor-1' })).toBeNull();
    // The tracker does not answer: the events are counted all the same.
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get: () => ({ contactsOfVisitors: () => Promise.reject(new Error('down')) }),
    } as unknown as NonNullable<Env['ANALYTICS']>;
    expect(await who(load)).toEqual({ id: ada, verified: false });
  });

  it('a visitor who only told the tracker an address is declared, like an address in the URL', async () => {
    for (const source of ['form', 'booking', 'email']) {
      tracker({ 'visitor-1': bob }, ACME.id, source);
      expect(await who({ visitor: 'visitor-1' }), source).toEqual({ id: bob, verified: true });
    }
    // Written by anyone in the page, in a payment or by a server: no proof of who is watching.
    for (const source of ['identify', 'order', 'api']) {
      tracker({ 'visitor-1': bob }, ACME.id, source);
      expect(await who({ visitor: 'visitor-1' }), source).toEqual({ id: bob, verified: false });
      expect(await who({ visitor: 'visitor-1', email: 'ada@example.test' }), source).toEqual({
        id: ada,
        verified: false,
      });
    }
  });

  it('an address in the URL is only declared, unless the workspace trusts it', async () => {
    expect(await who({ email: ' ADA@example.test ' })).toEqual({ id: ada, verified: false });
    for (const email of [
      'nobody@example.test',
      'not an address',
      '',
      'ada@example.test;bob@example.test',
    ]) {
      expect(await who({ email }), email).toBeNull();
    }
    t.op('videos.settings.update', { trust_email_param: true });
    expect(await who({ email: 'ada@example.test' })).toEqual({ id: ada, verified: true });
    t.op('contacts.delete', { id: ada });
    expect(await who({ email: 'ada@example.test' })).toBeNull();
    // Looked up, never created.
    expect(t.db.all(`SELECT id FROM crm_contacts`)).toHaveLength(2);
  });

  it('refuses what is not a message of the player', async () => {
    const good = body();
    const input = (change: object) => ({ embedId, host: '', body: { ...good, ...change } });
    for (const bad of [
      input({ id: 'short' }),
      input({ viewer: 'has spaces in it, no' }),
      input({ events: [{ t: 'buy' }] }),
      input({ events: [{ t: 'progress', s: 131, m: 0, steps: [], muted_steps: [] }] }),
      input({ events: [{ t: 'progress', s: 1, m: 0, steps: [[0, 200]], muted_steps: [] }] }),
      input({ events: Array.from({ length: 51 }, () => ({ t: 'load' })) }),
      input({ device: 'tv' }),
      input({ plays: 1000 }),
      { ...input({}), embedId: 'short' },
      { ...input({}), tenantId: 't_beta' },
    ]) {
      expect(await refused(call('videos.track', bad)), JSON.stringify(bad).slice(0, 200)).toEqual([
        400,
        'bad_request',
      ]);
    }
    expect(sent).toEqual([]);
  });

  it('120 messages a minute for each address', async () => {
    for (let i = 0; i < 120; i += 1) await track(body());
    expect(await refused(track(body()))).toEqual([429, 'rate_limited']);
    expect(sent).toHaveLength(120);
    await track(body(), { ip: '198.51.100.9' });
    h.clock.advance(60_000);
    await track(body());
    expect(sent).toHaveLength(122);
  });
});
