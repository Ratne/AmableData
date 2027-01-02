import { z } from 'zod';
import type { PublicVideoDefinition } from './definition';

/**
 * Contract of the public player: what the edge answers to `/video.js` on any
 * page, what the edge asks the core, and the viewing events sent back.
 */

/** Everything the edge needs to serve a video, without asking the core again for a while. */
export interface VideoDelivery {
  readonly tenantId: string;
  readonly embedId: string;
  readonly name: string;
  /** Changes with every save. */
  readonly version: number;
  /** The version being watched; null while the first one is processed. */
  readonly source: VideoDeliverySource | null;
  /** Versions just replaced, for who was already watching them. */
  readonly previous: ReadonlyArray<VideoDeliverySource & { readonly until: number }>;
  readonly definition: PublicVideoDefinition;
  readonly captions: ReadonlyArray<{ readonly locale: string; readonly label: string }>;
  /** Not empty: only these websites, with signed addresses. */
  readonly allowedDomains: readonly string[];
  /** Domains of the workspace, whose pages may always show its videos; empty without limits. */
  readonly ownDomains: readonly string[];
  readonly expiry: {
    /** Epoch ms. */
    readonly at: number | null;
    readonly mode: 'message' | 'redirect';
    readonly text: string;
    readonly url: string;
  };
}
export interface VideoDeliverySource {
  readonly id: string;
  readonly jobId: string;
  readonly durationS: number;
  readonly width: number;
  readonly height: number;
  readonly poster: boolean;
}

/** `GET /vd/:slug/:embedId/config`. Addresses are paths on the origin of the script. */
export type VideoPublicConfig =
  | {
      readonly state: 'ready';
      readonly embed_id: string;
      readonly tenant: string;
      readonly version: number;
      readonly source_id: string;
      readonly duration_s: number;
      readonly width: number;
      readonly height: number;
      readonly playlist: string;
      readonly poster: string | null;
      readonly captions: ReadonlyArray<{ readonly locale: string; readonly label: string; readonly src: string }>;
      /** Epoch ms after which `playlist` must be asked again; null when it never expires. */
      readonly renew_at: number | null;
      /** Clock of the server (epoch ms), for the deadlines. */
      readonly now: number;
      readonly definition: PublicVideoDefinition;
    }
  | { readonly state: 'processing'; readonly embed_id: string }
  | {
      readonly state: 'expired';
      readonly embed_id: string;
      readonly mode: 'message' | 'redirect';
      readonly text: string;
      readonly url: string;
    };
export type VideoReadyConfig = Extract<VideoPublicConfig, { state: 'ready' }>;

/** `GET /vd/:slug/gallery/:embedId`. */
export interface VideoGalleryPublic {
  readonly embed_id: string;
  readonly name: string;
  readonly layout: 'grid' | 'playlist';
  readonly items: ReadonlyArray<{
    readonly embed_id: string;
    readonly title: string;
    readonly duration_s: number | null;
    readonly poster: string | null;
  }>;
}

// ----------------------------------------------------------------- events

export const VIDEO_EVENTS_MAX_BYTES = 16 * 1024;
export const VIDEO_EVENTS_MAX = 50;
/** Seconds of video one message can report: 30 s of playback at double speed, with some margin. */
export const VIDEO_EVENT_MAX_SECONDS = 130;

const at = z.number().min(0).max(86_400);
const itemId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
/** Steps of the video seen for the first time in this visit, as `[first, last]`. */
const steps = z.array(z.tuple([z.number().int().min(0).max(199), z.number().int().min(0).max(199)])).max(60);

export const videoEventSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('load') }),
  z.strictObject({ t: z.literal('preview') }),
  z.strictObject({ t: z.literal('play'), at }),
  z.strictObject({
    t: z.literal('progress'),
    /** Seconds of video played since the last message, with sound and silent. */
    s: z.number().min(0).max(VIDEO_EVENT_MAX_SECONDS),
    m: z.number().min(0).max(VIDEO_EVENT_MAX_SECONDS),
    steps,
    muted_steps: steps,
  }),
  z.strictObject({ t: z.literal('percent'), p: z.union([z.literal(25), z.literal(50), z.literal(75), z.literal(95)]) }),
  z.strictObject({ t: z.literal('complete') }),
  z.strictObject({ t: z.literal('cta_view'), id: itemId, at }),
  z.strictObject({ t: z.literal('cta_click'), id: itemId, at }),
  z.strictObject({ t: z.literal('moment'), id: itemId, at }),
]);
export type VideoEvent = z.infer<typeof videoEventSchema>;

/** Body of `POST /vd/:slug/:embedId/events` (JSON sent as text, no preflight). */
export const videoEventsBodySchema = z.strictObject({
  v: z.literal(1),
  /** Random id of the message: sent twice, it counts once. */
  id: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/),
  /** Random id kept in the browser; null when the page keeps nothing. */
  viewer: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/).nullable(),
  returning: z.boolean(),
  source: z.string().min(1).max(64),
  device: z.enum(['desktop', 'mobile', 'tablet']),
  /** Who is watching, sent once: signed token of a link in an email, or the address in the page URL. */
  identity: z
    .strictObject({
      token: z.string().max(1000).optional(),
      email: z.string().max(320).optional(),
      /** Visitor id of the tracker of the page (first-party cookie `amb_vid`), for pages on other domains. */
      visitor: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
    })
    .optional(),
  events: z.array(videoEventSchema).max(VIDEO_EVENTS_MAX),
});
export type VideoEventsBody = z.infer<typeof videoEventsBodySchema>;

// ------------------------------------------------------- edge ↔ core ops

export type VideosGatewayOps = {
  /** 404 for an unknown or deleted video. */
  'videos.delivery': { input: { embedId: string }; output: VideoDelivery };
  'videos.caption': { input: { embedId: string; locale: string }; output: { vtt: string } };
  'videos.gallery': { input: { embedId: string }; output: VideoGalleryPublic };
  /** Queues the events; `host` is the website of the page, never its address. */
  'videos.track': {
    input: { embedId: string; host: string; body: VideoEventsBody };
    output: { ok: true };
  };
};
