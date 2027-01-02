import {
  publicVideoDefinition,
  type Video,
  type VideoDefinition,
  type VideoReadyConfig,
} from '@amable/api-types';
import type { VideosClient } from '../api/client';
import type { VideoProblems } from './definition';

/**
 * The settings being edited as the preview can show them: items still to
 * complete are left out. null while something else is not valid (a colour half
 * typed): the preview keeps what it shows.
 */
export function shownDefinition(
  definition: VideoDefinition,
  problems: VideoProblems,
): VideoDefinition | null {
  const wrong = new Set([...problems.keys()].map((path) => path.split('.').slice(0, 2).join('.')));
  const whole = (list: 'ctas' | 'moments') => (_item: unknown, index: number) =>
    !wrong.has(`${list}.${String(index)}`);
  for (const path of wrong) {
    if (!/^(?:ctas|moments|allowed_domains)\./.test(path)) return null;
  }
  return {
    ...definition,
    ctas: definition.ctas.filter(whole('ctas')),
    moments: definition.moments.filter(whole('moments')),
  };
}

/** What the public address would answer to the player, with the files of the admin API. */
export function previewConfig(
  tenant: string,
  api: Pick<VideosClient, 'versionFile'> & { captions: Pick<VideosClient['captions'], 'fileUrl'> },
  video: Pick<Video, 'id' | 'embed_id' | 'source' | 'captions'>,
  definition: VideoDefinition,
): VideoReadyConfig | null {
  const { source } = video;
  if (source === null || source.duration_s === null) return null;
  return {
    state: 'ready',
    embed_id: video.embed_id,
    tenant,
    version: 1,
    source_id: source.id,
    duration_s: source.duration_s,
    width: source.width ?? 16,
    height: source.height ?? 9,
    playlist: api.versionFile(source.id, 'master.m3u8'),
    poster:
      definition.poster_url ||
      (source.poster_file === null ? null : api.versionFile(source.id, source.poster_file)),
    captions: video.captions.map(({ locale, label }) => ({
      locale,
      label,
      src: api.captions.fileUrl(video.id, locale),
    })),
    renew_at: null,
    now: 0,
    definition: publicVideoDefinition(definition),
  };
}
