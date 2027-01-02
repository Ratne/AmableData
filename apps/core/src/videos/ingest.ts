import {
  videoBucketCount,
  type VideoDefinition,
  type VideoEvent,
  type VideoEventsBody,
} from '@amable/api-types';
import type { OutboxEventPayloads, VideosOutboxEventType } from '@amable/core';
import { liveContact } from '../analytics/registry-ops';
import type { CrmContext } from '../crm/context';
import { emit, recordActivity } from '../crm/events';
import { parseJson } from '../crm/util';
import { VIEWER_SEEN_MS } from './purge';
import { definitionOf, utcDay, videoByEmbed, type VideoRow } from './model';

/**
 * Viewing events of the public players, counted in daily totals. They come
 * from a public address: every number has a ceiling (events per video and day,
 * viewers and websites counted one by one) and only known calls to action and
 * moments are counted. A message counts once (`video_batches`), however many
 * times the queue delivers it; a batch writes each total once.
 */

/** A message of the queue (`events-rollup`): no address, no email, the browser only as a hash. */
export interface VideoEventsMessage {
  type: 'video-events';
  tenantId: string;
  embedId: string;
  /** Received at, epoch ms: the day it counts for. */
  at: number;
  /** Website of the page, empty when unknown. */
  host: string;
  viewer: string | null;
  contact: { id: string; verified: boolean } | null;
  body: Omit<VideoEventsBody, 'viewer' | 'identity'>;
}

/** Messages counted per video and day: beyond it the numbers of that day stop growing. */
export const VIDEO_DAILY_MESSAGES_MAX = 500_000;
/** Different viewers counted one by one per video and day. */
export const VIDEO_DAILY_VIEWERS_MAX = 50_000;
/** Websites told apart per video and day; the others count together. */
const DAILY_DOMAINS_MAX = 200;
export const OTHER_DOMAINS = '(other)';
/** Names told apart by the two numbers below `n`. */
interface Tally {
  n: number;
  clicks: number;
  clickS: number;
}

interface DayTotals {
  video: VideoRow;
  definition: VideoDefinition;
  day: string;
  loads: number;
  previews: number;
  plays: number;
  completes: number;
  watched: number;
  muted: number;
  viewers: number;
  returning: number;
  capped: boolean;
  messages: number;
  /** Messages and viewers already counted today. */
  before: { messages: number; viewers: number };
  /** `kind` and `value` joined by a line break. */
  breakdown: Map<string, Tally>;
  /** Steps seen per version. */
  retention: Map<string, { steps: number[]; muted: number[] }>;
  domains: Set<string>;
}

function openDay(ctx: CrmContext, video: VideoRow, day: string): DayTotals {
  const before = ctx.db.all<{ events: number; viewers: number }>(
    `SELECT events, viewers FROM video_stats_daily WHERE video_id = ? AND day = ?`,
    video.id,
    day,
  )[0];
  return {
    video,
    definition: definitionOf(video),
    day,
    loads: 0,
    previews: 0,
    plays: 0,
    completes: 0,
    watched: 0,
    muted: 0,
    viewers: 0,
    returning: 0,
    capped: false,
    messages: 0,
    before: { messages: before?.events ?? 0, viewers: before?.viewers ?? 0 },
    breakdown: new Map(),
    retention: new Map(),
    domains: new Set(
      ctx.db
        .all<{ value: string }>(
          `SELECT value FROM video_breakdown_daily WHERE video_id = ? AND day = ? AND kind = 'domain'`,
          video.id,
          day,
        )
        .map((row) => row.value),
    ),
  };
}

function tally(totals: DayTotals, kind: string, value: string): Tally {
  const key = `${kind}\n${value}`;
  const found = totals.breakdown.get(key) ?? { n: 0, clicks: 0, clickS: 0 };
  totals.breakdown.set(key, found);
  return found;
}

/** Steps of the version, null when it is not one of this video (or has no duration yet). */
function stepsOf(ctx: CrmContext, totals: DayTotals, sourceId: string) {
  const open = totals.retention.get(sourceId);
  if (open !== undefined) return open;
  const source = ctx.db.all<{ duration_s: number | null }>(
    `SELECT duration_s FROM video_sources WHERE id = ? AND video_id = ?`,
    sourceId,
    totals.video.id,
  )[0];
  if (source === undefined || source.duration_s === null) return null;
  const size = videoBucketCount(source.duration_s);
  const stored = ctx.db.all<{ steps: string; muted_steps: string }>(
    `SELECT steps, muted_steps FROM video_retention_daily WHERE source_id = ? AND day = ?`,
    sourceId,
    totals.day,
  )[0];
  const list = (raw: string | undefined): number[] => {
    const values = parseJson<number[]>(raw, []);
    return Array.from({ length: size }, (_, i) => values[i] ?? 0);
  };
  const fresh = { steps: list(stored?.steps), muted: list(stored?.muted_steps) };
  totals.retention.set(sourceId, fresh);
  return fresh;
}

/** One more visit on every step of the ranges, each step once. */
function addSteps(counts: number[], ranges: ReadonlyArray<readonly [number, number]>): void {
  const seen = new Set<number>();
  for (const [first, last] of ranges) {
    for (let i = first; i <= Math.min(last, counts.length - 1); i += 1) seen.add(i);
  }
  for (const i of seen) counts[i] = (counts[i] ?? 0) + 1;
}

function countEvent(ctx: CrmContext, totals: DayTotals, item: VideoEventsMessage, event: VideoEvent) {
  const { definition } = totals;
  switch (event.t) {
    case 'load':
      totals.loads += 1;
      return;
    case 'preview':
      totals.previews += 1;
      return;
    case 'play': {
      totals.plays += 1;
      tally(totals, 'device', item.body.device).n += 1;
      if (item.host === '') return;
      const host =
        totals.domains.has(item.host) || totals.domains.size < DAILY_DOMAINS_MAX
          ? item.host
          : OTHER_DOMAINS;
      totals.domains.add(host);
      tally(totals, 'domain', host).n += 1;
      return;
    }
    case 'progress': {
      totals.watched += event.s;
      totals.muted += event.m;
      if (event.steps.length === 0 && event.muted_steps.length === 0) return;
      const steps = stepsOf(ctx, totals, item.body.source);
      if (steps === null) return;
      addSteps(steps.steps, event.steps);
      addSteps(steps.muted, event.muted_steps);
      return;
    }
    case 'complete':
      totals.completes += 1;
      return;
    case 'cta_view':
      if (definition.ctas.some((cta) => cta.id === event.id)) tally(totals, 'cta', event.id).n += 1;
      return;
    case 'cta_click':
      if (definition.ctas.some((cta) => cta.id === event.id)) {
        const cta = tally(totals, 'cta', event.id);
        cta.clicks += 1;
        cta.clickS += event.at;
      }
      return;
    case 'moment':
      if (definition.moments.some((m) => m.id === event.id)) {
        tally(totals, 'moment', event.id).n += 1;
      }
      return;
    case 'percent':
      return;
  }
}

function countViewer(ctx: CrmContext, totals: DayTotals, item: VideoEventsMessage): void {
  if (item.viewer === null) return;
  if (totals.before.viewers + totals.viewers >= VIDEO_DAILY_VIEWERS_MAX) {
    totals.capped = true;
    return;
  }
  const added = ctx.db.all(
    `INSERT OR IGNORE INTO video_viewers_daily (video_id, day, viewer) VALUES (?, ?, ?) RETURNING 1`,
    totals.video.id,
    totals.day,
    item.viewer,
  ).length;
  totals.viewers += added;
  if (item.body.returning) totals.returning += added;
}

function save(ctx: CrmContext, totals: DayTotals): void {
  const { video, day } = totals;
  ctx.db.run(
    `INSERT INTO video_stats_daily (video_id, day, loads, previews, plays, completes, watched_s, muted_s,
       viewers, returning_viewers, viewers_capped, events, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (video_id, day) DO UPDATE SET loads = loads + excluded.loads,
       previews = previews + excluded.previews, plays = plays + excluded.plays,
       completes = completes + excluded.completes, watched_s = watched_s + excluded.watched_s,
       muted_s = muted_s + excluded.muted_s, viewers = viewers + excluded.viewers,
       returning_viewers = returning_viewers + excluded.returning_viewers,
       viewers_capped = MAX(viewers_capped, excluded.viewers_capped),
       events = events + excluded.events, updated_at = excluded.updated_at`,
    video.id,
    day,
    totals.loads,
    totals.previews,
    totals.plays,
    totals.completes,
    totals.watched,
    totals.muted,
    totals.viewers,
    totals.returning,
    totals.capped ? 1 : 0,
    totals.messages,
    ctx.now(),
  );
  for (const [key, { n, clicks, clickS }] of totals.breakdown) {
    const [kind = '', value = ''] = key.split('\n');
    ctx.db.run(
      `INSERT INTO video_breakdown_daily (video_id, day, kind, value, n, clicks, click_s)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (video_id, day, kind, value) DO UPDATE SET n = n + excluded.n,
         clicks = clicks + excluded.clicks, click_s = click_s + excluded.click_s`,
      video.id,
      day,
      kind,
      value,
      n,
      clicks,
      clickS,
    );
  }
  for (const [sourceId, { steps, muted }] of totals.retention) {
    ctx.db.run(
      `INSERT INTO video_retention_daily (source_id, day, video_id, steps, muted_steps) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (source_id, day) DO UPDATE SET steps = excluded.steps, muted_steps = excluded.muted_steps`,
      sourceId,
      day,
      video.id,
      JSON.stringify(steps),
      JSON.stringify(muted),
    );
  }
}

// --------------------------------------------------------------- contacts

/**
 * Which contact this browser is. A signed link or a form beats the address in
 * the URL of the page; what is already proven is never replaced by a guess.
 */
function linkViewer(
  ctx: CrmContext,
  viewer: string,
  contact: { id: string; verified: boolean },
): void {
  ctx.db.run(
    `INSERT INTO video_viewers (viewer, contact_id, verified, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (viewer) DO UPDATE SET contact_id = excluded.contact_id, verified = excluded.verified,
       updated_at = excluded.updated_at
     WHERE excluded.verified >= video_viewers.verified`,
    viewer,
    contact.id,
    contact.verified ? 1 : 0,
    ctx.now(),
  );
}

function contactOf(
  ctx: CrmContext,
  item: VideoEventsMessage,
): { id: string; verified: boolean } | null {
  // The link of an old email still names a contact merged into another one since then.
  const id = item.contact === null ? null : liveContact(ctx, item.contact.id);
  const told = item.contact === null || id === null ? null : { ...item.contact, id };
  if (told !== null && item.viewer !== null) linkViewer(ctx, item.viewer, told);
  const known =
    item.viewer === null
      ? undefined
      : ctx.db.all<{ contact_id: string; verified: number; updated_at: number }>(
          `SELECT contact_id, verified, updated_at FROM video_viewers WHERE viewer = ?`,
          item.viewer,
        )[0];
  if (known === undefined) return told;
  if (known.updated_at < ctx.now() - VIEWER_SEEN_MS) {
    ctx.db.run(`UPDATE video_viewers SET updated_at = ? WHERE viewer = ?`, ctx.now(), item.viewer);
  }
  return liveContact(ctx, known.contact_id) === known.contact_id
    ? { id: known.contact_id, verified: known.verified === 1 }
    : null;
}

/** What the contact did, for its timeline and the automations: each fact once a day per video. */
function contactEvents(
  ctx: CrmContext,
  totals: DayTotals,
  item: VideoEventsMessage,
  contact: { id: string; verified: boolean },
): number {
  const { video, definition, day } = totals;
  const refs = { contactId: contact.id, videoId: video.id };
  let emitted = 0;
  const record = <K extends VideosOutboxEventType>(
    type: K,
    detail: string,
    payload: OutboxEventPayloads[K],
    extra: Record<string, unknown> = {},
  ) => {
    const fresh = ctx.db.all(
      `INSERT OR IGNORE INTO video_contact_events (contact_id, video_id, kind, detail, day)
       VALUES (?, ?, ?, ?, ?) RETURNING 1`,
      contact.id,
      video.id,
      // Apart: what a stranger declares must not keep the proven fact from starting the automations.
      contact.verified ? type : `declared:${type}`,
      detail,
      day,
    );
    if (fresh.length === 0) return;
    const timeline = { videoName: video.name, ...extra };
    if (contact.verified) {
      emit(ctx, type, payload, timeline);
      emitted += 1;
    } else {
      // Anyone can write an address in a URL: shown on the timeline, nothing starts from it.
      recordActivity(ctx, ctx.newId(), type, payload, ctx.now(), { ...timeline, declared: true });
    }
  };
  for (const event of item.body.events) {
    if (event.t === 'play') record('video.play', '', refs);
    else if (event.t === 'complete') record('video.completed', '', refs);
    else if (event.t === 'percent') {
      record('video.percent_reached', String(event.p), { ...refs, percent: event.p });
    } else if (event.t === 'moment') {
      const moment = definition.moments.find((m) => m.id === event.id);
      if (moment !== undefined) {
        record('video.moment_reached', moment.id, { ...refs, momentId: moment.id }, {
          momentName: moment.name,
        });
      }
    } else if (event.t === 'cta_click') {
      const cta = definition.ctas.find((c) => c.id === event.id);
      if (cta !== undefined) {
        record('video.cta_clicked', cta.id, { ...refs, ctaId: cta.id }, { ctaLabel: cta.label });
      }
    }
  }
  return emitted;
}

/** Counts a batch of messages; `emitted` events are in the outbox (the caller wakes the engine). */
function ingest(
  ctx: CrmContext,
  input: { items: readonly VideoEventsMessage[] },
): { counted: number; emitted: number } {
  const days = new Map<string, DayTotals>();
  const videos = new Map<string, VideoRow | null>();
  let counted = 0;
  let emitted = 0;
  for (const item of input.items) {
    let video = videos.get(item.embedId);
    if (video === undefined) {
      video = videoByEmbed(ctx, item.embedId);
      videos.set(item.embedId, video);
    }
    if (video === null) continue;
    const day = utcDay(item.at);
    const key = `${video.id}\n${day}`;
    const totals = days.get(key) ?? openDay(ctx, video, day);
    days.set(key, totals);
    if (totals.before.messages + totals.messages >= VIDEO_DAILY_MESSAGES_MAX) continue;
    const fresh = ctx.db.all(
      `INSERT OR IGNORE INTO video_batches (id, created_at) VALUES (?, ?) RETURNING 1`,
      `${item.embedId}:${item.body.id}`,
      ctx.now(),
    );
    if (fresh.length === 0) continue;
    counted += 1;
    totals.messages += 1;
    countViewer(ctx, totals, item);
    for (const event of item.body.events) countEvent(ctx, totals, item, event);
    const contact = contactOf(ctx, item);
    if (contact !== null) emitted += contactEvents(ctx, totals, item, contact);
  }
  for (const totals of days.values()) if (totals.messages > 0) save(ctx, totals);
  return { counted, emitted };
}

/** A form of the player was sent and its contact is known: from now on this browser is that contact. */
function linkFormViewer(ctx: CrmContext, input: { viewer: string; contact_id: string }): { ok: true } {
  linkViewer(ctx, input.viewer, { id: input.contact_id, verified: true });
  return { ok: true };
}

export const videoIngestOps = {
  'videos.ingest': ingest,
  'videos.linkViewer': linkFormViewer,
} as const;
