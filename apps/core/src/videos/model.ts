import { readVideoDefinition, type VideoDefinition } from '@amable/api-types';
import { sha256Hex } from '@amable/auth';
import type { CrmContext } from '../crm/context';
import { notFound } from '../crm/errors';
import { parseJson } from '../crm/util';
import { randomKey } from '../shortlinks/ops';

/** Row of a video (TenantDb, migration 0073) and the small helpers every part of the module uses. */
export interface VideoRow {
  id: string;
  embed_id: string;
  name: string;
  folder_id: string | null;
  definition: string;
  template_id: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export const DAY_MS = 86_400_000;
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The browser of a visitor as it is stored: its own key never leaves the request. */
export const viewerHash = (tenantId: string, viewer: string): Promise<string> =>
  sha256Hex(`${tenantId}:${viewer}`);

/** 21 characters over 62: public, never reused, not guessable. */
export const newEmbedId = (): string => randomKey(21);

export function anyVideo(ctx: CrmContext, id: string): VideoRow {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM videos WHERE id = ?`, id)[0];
  if (row === undefined) throw notFound('video', id);
  return row;
}

export function liveVideo(ctx: CrmContext, id: string): VideoRow {
  const row = anyVideo(ctx, id);
  if (row.deleted_at !== null) throw notFound('video', id);
  return row;
}

/** A live video by its public id, null when unknown or deleted. */
export function videoByEmbed(ctx: CrmContext, embedId: string): VideoRow | null {
  return (
    ctx.db.all<VideoRow>(
      `SELECT * FROM videos WHERE embed_id = ? AND deleted_at IS NULL`,
      embedId,
    )[0] ?? null
  );
}

export const definitionOf = (row: Pick<VideoRow, 'definition'>): VideoDefinition =>
  readVideoDefinition(parseJson<unknown>(row.definition, null));
