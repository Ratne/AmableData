import {
  publicVideoDefinition,
  VIDEO_REPLACED_GRACE_MS,
  type VideoDelivery,
  type VideoDeliverySource,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { notFound } from '../crm/errors';
import { definitionOf, liveVideo, videoByEmbed } from './model';
import { currentSources, type SourceRow } from './sources';
import { findGallery, getSettings } from './videos';

/** What the edge asks to serve a video, its captions and galleries (`./gateway.ts`). */

const deliverySource = (row: SourceRow): VideoDeliverySource => ({
  id: row.id,
  jobId: row.hls_prefix?.slice('hls/'.length) ?? '',
  durationS: row.duration_s ?? 0,
  width: row.width ?? 0,
  height: row.height ?? 0,
  poster: row.poster_file !== null,
});

function byEmbed(ctx: CrmContext, embedId: string) {
  const row = videoByEmbed(ctx, embedId);
  if (row === null) throw notFound('video', embedId);
  return row;
}

function delivery(ctx: CrmContext, input: { embed_id: string }): Omit<VideoDelivery, 'tenantId' | 'ownDomains'> {
  const row = byEmbed(ctx, input.embed_id);
  const definition = definitionOf(row);
  const { ready } = currentSources(ctx, row.id);
  const previous = ctx.db.all<SourceRow & { retired_at: number }>(
    `SELECT * FROM video_sources WHERE video_id = ? AND retired_at > ? ORDER BY retired_at DESC LIMIT 5`,
    row.id,
    ctx.now() - VIDEO_REPLACED_GRACE_MS,
  );
  return {
    embedId: row.embed_id,
    name: row.name,
    version: row.updated_at,
    source: ready === null ? null : deliverySource(ready),
    previous: previous.map((old) => ({
      ...deliverySource(old),
      until: old.retired_at + VIDEO_REPLACED_GRACE_MS,
    })),
    definition: publicVideoDefinition(definition),
    captions: ctx.db.all<{ locale: string; label: string }>(
      `SELECT locale, label FROM video_captions WHERE video_id = ? ORDER BY locale`,
      row.id,
    ),
    allowedDomains: definition.allowed_domains,
    expiry: {
      at: definition.expiry.at === null ? null : Date.parse(definition.expiry.at),
      mode: definition.expiry.mode,
      text: definition.expiry.text,
      url: definition.expiry.url,
    },
  };
}

function caption(ctx: CrmContext, input: { embed_id: string; locale: string }): { vtt: string } {
  const row = byEmbed(ctx, input.embed_id);
  const found = ctx.db.all<{ vtt: string }>(
    `SELECT vtt FROM video_captions WHERE video_id = ? AND locale = ?`,
    row.id,
    input.locale,
  )[0];
  if (found === undefined) throw notFound('captions', input.locale);
  return found;
}

interface GalleryDelivery {
  name: string;
  layout: 'grid' | 'playlist';
  items: Array<{
    embed_id: string;
    title: string;
    duration_s: number | null;
    /** Image chosen in the settings; empty: the frame made by the processing. */
    poster_url: string;
    poster: boolean;
  }>;
}

/** Only the videos that can be watched now: deleted, expired or not yet processed ones are left out. */
function gallery(ctx: CrmContext, input: { embed_id: string }): GalleryDelivery {
  const found = findGallery(ctx, 'embed_id', input.embed_id);
  const now = ctx.now();
  return {
    name: found.name,
    layout: found.layout,
    items: found.items.flatMap((item) => {
      let row;
      try {
        row = liveVideo(ctx, item.video_id);
      } catch {
        return [];
      }
      const { ready } = currentSources(ctx, row.id);
      const definition = definitionOf(row);
      const expired = definition.expiry.at !== null && Date.parse(definition.expiry.at) <= now;
      if (ready === null || expired) return [];
      return [
        {
          embed_id: row.embed_id,
          title: item.title === '' ? row.name : item.title,
          duration_s: ready.duration_s,
          poster_url: definition.poster_url,
          poster: ready.poster_file !== null,
        },
      ];
    }),
  };
}

/**
 * Contact with an address found in the URL of the page. Nothing of the answer
 * reaches the visitor. `verified` only when the workspace chose to trust those
 * addresses (`trust_email_param`).
 */
function contactOfEmail(
  ctx: CrmContext,
  input: { email: string },
): { contact_id: string; verified: boolean } | null {
  const row = ctx.db.all<{ id: string }>(
    `SELECT c.id FROM crm_contact_emails e JOIN crm_contacts c ON c.id = e.contact_id
     WHERE e.email_normalized = ? AND c.deleted_at IS NULL ORDER BY c.created_at, c.id LIMIT 1`,
    input.email.trim().toLowerCase(),
  )[0];
  return row === undefined
    ? null
    : { contact_id: row.id, verified: getSettings(ctx).trust_email_param };
}

export const videoDeliveryOps = {
  'videos.delivery': delivery,
  'videos.caption': caption,
  'videos.gallery': gallery,
  'videos.contactOfEmail': contactOfEmail,
} as const;
