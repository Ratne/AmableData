import {
  VIDEO_EMBED_ID_RE,
  videoEventsBodySchema,
  type VideoGalleryPublic,
  type VideosGatewayOps,
} from '@amable/api-types';
import { PROVEN_LINK_SOURCES, tenantSitesStub } from '@amable/app-edge/analytics';
import { verifyContactToken } from '@amable/core';
import { z } from 'zod';
import { contactTokenSecrets } from '../analytics/runtime';
import { getAuthServices } from '../auth/services';
import { servingDomains } from '../pages/served-url';
import { GatewayError, type GatewayContext, type GatewayHandlers } from '../public/context';
import type { VideoEventsMessage } from './ingest';
import { viewerHash } from './model';

/**
 * What the edge worker asks for the public players (`/vd/<slug>/<embedId>/…`):
 * the facts to serve a video, captions, galleries, and the viewing events to
 * count. Who is watching is resolved here: the queue never carries an address.
 */

type Input<K extends keyof VideosGatewayOps> = VideosGatewayOps[K]['input'];
type Output<K extends keyof VideosGatewayOps> = VideosGatewayOps[K]['output'];

const embedId = z.string().regex(VIDEO_EMBED_ID_RE);
const embedSchema = z.strictObject({ embedId });
const captionSchema = embedSchema.extend({ locale: z.string().min(2).max(20) });
const trackSchema = embedSchema.extend({
  host: z.string().max(253),
  body: videoEventsBodySchema,
});

/** A player sends a message every 20 seconds and one for each thing that happens. */
const EVENTS_RATE = { name: 'videos:events:ip', limit: 120, windowMs: 60_000 } as const;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new GatewayError(400, 'bad_request', 'invalid input');
  return result.data;
}

async function delivery(ctx: GatewayContext, input: unknown): Promise<Output<'videos.delivery'>> {
  const { embedId: id } = parse(embedSchema, input);
  const video = await ctx.crm('videos.delivery', { embed_id: id });
  const ownDomains =
    video.allowedDomains.length === 0
      ? []
      : Object.keys(await servingDomains(ctx.env, ctx.tenant.id));
  return { tenantId: ctx.tenant.id, ownDomains, ...video };
}

async function caption(ctx: GatewayContext, input: unknown): Promise<Output<'videos.caption'>> {
  const { embedId: id, locale } = parse(captionSchema, input);
  return ctx.crm('videos.caption', { embed_id: id, locale });
}

async function gallery(ctx: GatewayContext, input: unknown): Promise<VideoGalleryPublic> {
  const { embedId: id } = parse(embedSchema, input);
  const found = await ctx.crm('videos.gallery', { embed_id: id });
  return {
    embed_id: id,
    name: found.name,
    layout: found.layout,
    items: found.items.map(({ poster_url, poster, ...item }) => ({
      ...item,
      poster:
        poster_url !== ''
          ? poster_url
          : poster
            ? `/vd/${ctx.tenant.slug}/${item.embed_id}/poster.jpg`
            : null,
    })),
  };
}

/**
 * Who is watching, from the strongest proof to the weakest: the signed link of
 * an email, the visitor the tracker of the page linked through a signed link,
 * a form or a booking, the address in the URL of the page, the visitor who
 * only told the tracker an address (these two are declared, never proven).
 */
async function contactOf(
  ctx: GatewayContext,
  body: Input<'videos.track'>['body'],
): Promise<VideoEventsMessage['contact']> {
  const { token, email, visitor: declared } = body.identity ?? {};
  if (token !== undefined) {
    const payload = await verifyContactToken(contactTokenSecrets(ctx.env), token);
    if (payload !== null && payload.t === ctx.tenant.id) return { id: payload.c, verified: true };
  }
  // Pages on other domains cannot send our cookie: the player reads the one of the page.
  const visitor = ctx.client.visitorId ?? declared ?? null;
  let told: string | null = null;
  if (
    visitor !== null &&
    ctx.env.ANALYTICS !== undefined &&
    body.events.some((event) => event.t === 'load')
  ) {
    const linked = await tenantSitesStub(ctx.env.ANALYTICS, ctx.tenant.id)
      .contactsOfVisitors([visitor])
      .catch(() => []);
    const proven = linked.find((link) => PROVEN_LINK_SOURCES.has(link.source));
    if (proven !== undefined) return { id: proven.contactId, verified: true };
    told = linked[0]?.contactId ?? null;
  }
  if (email !== undefined && z.email().safeParse(email.trim()).success) {
    const found = await ctx.crm('videos.contactOfEmail', { email });
    if (found !== null) return { id: found.contact_id, verified: found.verified };
  }
  return told === null ? null : { id: told, verified: false };
}

async function track(ctx: GatewayContext, input: unknown): Promise<Output<'videos.track'>> {
  const { embedId: id, host, body } = parse(trackSchema, input);
  const { portalLimiter } = await getAuthServices(ctx.env);
  const limit = await portalLimiter.consume(
    EVENTS_RATE,
    `video:${ctx.tenant.id}:${ctx.client.ip ?? 'unknown'}`,
  );
  if (!limit.allowed) throw new GatewayError(429, 'rate_limited', 'too many requests, retry later');
  const { viewer, identity: _identity, ...counted } = body;
  const message: VideoEventsMessage = {
    type: 'video-events',
    tenantId: ctx.tenant.id,
    embedId: id,
    at: Date.now(),
    host,
    viewer: viewer === null ? null : await viewerHash(ctx.tenant.id, viewer),
    contact: await contactOf(ctx, body),
    body: counted,
  };
  await ctx.env.EVENTS_ROLLUP.send(message);
  return { ok: true };
}

/** Public ops reachable from the edge worker (see `VideosGatewayOps`). */
export const videosGatewayHandlers: GatewayHandlers = {
  'videos.delivery': delivery,
  'videos.caption': caption,
  'videos.gallery': gallery,
  'videos.track': track,
};
