import type { CrmContext } from '../crm/context';
import { definitionOf, type VideoRow } from './model';

/**
 * Names behind the ids of a `video.*` event, for the steps of an automation.
 * A video deleted in the meantime gives empty texts, like a moment or a call
 * to action removed from it.
 */
function eventTexts(
  ctx: CrmContext,
  input: { videoId: string; momentId?: string; ctaId?: string },
): {
  embedId: string;
  videoName: string;
  momentName?: string;
  /** Second of the video where the moment is. */
  second?: number;
  ctaLabel?: string;
} {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM videos WHERE id = ?`, input.videoId)[0];
  const definition = row === undefined ? null : definitionOf(row);
  const moment = definition?.moments.find((m) => m.id === input.momentId);
  return {
    embedId: row?.embed_id ?? '',
    videoName: row?.name ?? '',
    ...(input.momentId === undefined ? {} : { momentName: moment?.name ?? '' }),
    ...(moment === undefined ? {} : { second: moment.at_s }),
    ...(input.ctaId === undefined
      ? {}
      : { ctaLabel: definition?.ctas.find((c) => c.id === input.ctaId)?.label ?? '' }),
  };
}

export const videoAutomationOps = {
  'videos.eventTexts': eventTexts,
} as const;
