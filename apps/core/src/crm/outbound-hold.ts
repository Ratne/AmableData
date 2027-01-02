import { z } from 'zod';
import type { pagesOps } from '../pages/ops';
import type { videosOps } from '../videos/ops';
import type { CrmContext } from './context';
import { first } from './db/sql';
import { CrmError } from './errors';
import { parseJson } from './util';

export const OUTBOUND_HOLD_META_KEY = 'mcp.outbound_hold';
const stateSchema = z
  .strictObject({
    generation: z.int().nonnegative(),
    held: z.boolean(),
    restoring: z.int().positive().optional(),
  })
  .refine(
    (state) => state.restoring === undefined || (state.held && state.restoring <= state.generation),
  );
type StoredHold = z.infer<typeof stateSchema>;
type OutboundHold = Pick<StoredHold, 'generation' | 'held'>;

function readStoredHold(ctx: Pick<CrmContext, 'db'>): StoredHold {
  const row = first<{ value: string }>(
    ctx.db,
    'SELECT value FROM tenant_meta WHERE key = ?',
    OUTBOUND_HOLD_META_KEY,
  );
  if (row === undefined) return { generation: 0, held: false };
  const state = stateSchema.safeParse(parseJson<unknown>(row.value, null));
  if (!state.success) throw new CrmError('internal_error', 'Invalid workspace outbound hold.');
  return state.data;
}

export function readOutboundHold(
  ctx: Pick<CrmContext, 'db'>,
  _input: Record<string, never> = {},
): StoredHold {
  return readStoredHold(ctx);
}

function save(ctx: CrmContext, state: StoredHold): void {
  ctx.db.run(
    'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    OUTBOUND_HOLD_META_KEY,
    JSON.stringify(state),
  );
}

function nextGeneration(generation: number): number {
  if (generation === Number.MAX_SAFE_INTEGER) {
    throw new CrmError('internal_error', 'Workspace outbound hold generation exhausted.');
  }
  return generation + 1;
}

/** Uploads, page drafts and saved sections reach nobody until somebody publishes or sends them. */
const UNPUBLISHED_WORK = new Set<string>([
  'pages.create',
  'pages.duplicate',
  'pages.import',
  'pages.saveDraft',
  'pages.applyDraftOps',
  'pages.restoreVersion',
  'pages.createSavedSection',
  'pages.updateSavedSection',
  'pages.createMedia',
  // A new template reaches visitors only when published; the update outcome is bookkeeping.
  'pages.createTemplate',
  'pages.setTemplateSync',
  // Files keep their URL in any folder: filing them changes nothing visitors see.
  'pages.mediaFolders.create',
  'pages.mediaFolders.update',
  'pages.mediaFolders.delete',
  'pages.mediaFolders.moveItems',
  // A new video is on no page yet; templates and folders are never seen by visitors.
  'videos.create',
  'videos.folders.create',
  'videos.folders.update',
  'videos.folders.delete',
  'videos.templates.create',
  'videos.templates.update',
  'videos.templates.delete',
] satisfies (keyof typeof pagesOps | keyof typeof videosOps)[]);

/** Whether a write by an agent key without `outbound` has to pause scheduled sends. */
export function writeNeedsHold(ctx: Pick<CrmContext, 'db'>, op: string, input: unknown): boolean {
  if (op !== 'pages.update') return !UNPUBLISHED_WORK.has(op);
  // The title, SEO and settings are part of the draft; the address of a live page changes at once.
  const { id, data } = input as { id: string; data: { path?: unknown; host?: unknown } };
  if (data.path === undefined && data.host === undefined) return false;
  return (
    first<{ status: string }>(ctx.db, 'SELECT status FROM page_pages WHERE id = ?', id)?.status !==
    'draft'
  );
}

export function holdOutbound(ctx: CrmContext): void {
  const state = readStoredHold(ctx);
  const generation = nextGeneration(state.generation);
  if (!state.held) startHoldPeriod(ctx, generation);
  save(ctx, { ...state, generation, held: true });
}

function startHoldPeriod(ctx: CrmContext, generation: number): void {
  ctx.db.run(
    'INSERT INTO mcp_outbound_hold_periods (generation, started_at) VALUES (?, ?)',
    generation,
    ctx.now(),
  );
}

/** Use the original queue envelope so late arrivals and all retries have the same lifetime. */
export function automationEmailExpired(
  ctx: CrmContext,
  input: { requestedAt: string; notAfter: string },
): boolean {
  const requestedAt = Date.parse(input.requestedAt);
  const notAfter = Date.parse(input.notAfter);
  if (!Number.isFinite(requestedAt) || !Number.isFinite(notAfter) || notAfter < requestedAt) {
    return true;
  }
  const now = ctx.now();
  if (now <= notAfter) return false;
  const suspended = first<{ elapsed: number }>(
    ctx.db,
    `SELECT COALESCE(SUM(MAX(0, MIN(?, COALESCE(ended_at, ?)) - MAX(?, started_at))), 0) AS elapsed
     FROM mcp_outbound_hold_periods WHERE ended_at IS NULL OR ended_at > ?`,
    now,
    now,
    requestedAt,
    requestedAt,
  )!.elapsed;
  return now - suspended > notAfter;
}

export function approveOutboundHold(ctx: CrmContext, input: { generation: number }): OutboundHold {
  const { generation, held, restoring } = readStoredHold(ctx);
  if (restoring !== undefined) {
    const message = 'Workspace backup restore in progress.';
    throw new CrmError('conflict', message, [{ path: 'restore', message }]);
  }
  if (generation !== input.generation) {
    throw new CrmError('conflict', 'Workspace outbound hold generation changed.');
  }
  const state = { generation, held: false };
  if (held) {
    ctx.db.run(
      'UPDATE mcp_outbound_hold_periods SET ended_at = MAX(started_at, ?) WHERE ended_at IS NULL',
      ctx.now(),
    );
    save(ctx, state);
  }
  return state;
}

export function beginOutboundHoldRestore(ctx: CrmContext, previous?: number): number | null {
  const state = readStoredHold(ctx);
  if (state.restoring !== previous) return null;
  const generation = nextGeneration(state.generation);
  if (!state.held) startHoldPeriod(ctx, generation);
  save(ctx, { generation, held: true, restoring: generation });
  return generation;
}

export function requireOutboundHoldRestore(ctx: CrmContext, restore: number | undefined): void {
  if (restore === undefined || readStoredHold(ctx).restoring !== restore) {
    throw new CrmError('conflict', 'Workspace backup restore authorization changed.');
  }
}

export function finishOutboundHoldRestore(ctx: CrmContext, restore: number): boolean {
  const state = readStoredHold(ctx);
  if (state.restoring !== restore) return false;
  save(ctx, { generation: nextGeneration(state.generation), held: true });
  return true;
}

export function requireOutboundHoldGeneration(ctx: CrmContext, generation: number): void {
  const state = readOutboundHold(ctx);
  if (state.held || state.generation !== generation) {
    const message = 'Scheduled outbound authorization changed.';
    throw new CrmError('conflict', message, [{ path: 'outboundHoldGeneration', message }]);
  }
}
