import type { VideoCtaInput, VideoDefinitionPatch, VideoEvent } from '@amable/api-types';
import { ulid } from 'ulid';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import type { VideoEventsMessage } from '../../src/videos/ingest';
import type { TestTenant } from '../crm/helpers';

/** A button on the video, as a client sends it. */
export const button = (start_s: number, extra: Partial<VideoCtaInput> = {}): VideoCtaInput => ({
  label: 'Internal name',
  type: 'button',
  start_s,
  button: { text: 'Buy now', url: 'https://shop.example/buy' },
  ...extra,
});

/** Custom code of the customer on the video. */
export const html = (content: string, extra: Partial<VideoCtaInput> = {}): VideoCtaInput => ({
  label: 'Code',
  type: 'html',
  start_s: 5,
  html: { content },
  ...extra,
});

export const newVideo = (t: TestTenant, definition: VideoDefinitionPatch = {}, name = 'Launch') =>
  t.op('videos.create', { name, definition, allow_html: false });

/** Folder of a version on R2. */
export const versionFolder = (tenantId: string, versionId: string): string =>
  `tenants/${tenantId}/videos/${versionId}/`;

/** A version whose file is received, waiting for its processing. */
export function queuedVersion(t: TestTenant, videoId: string, tenantId = 't_acme'): string {
  const id = ulid();
  t.op('videos.sources.createUpload', {
    id,
    video_id: videoId,
    source_key: `${versionFolder(tenantId, id)}source.mp4`,
    source_filename: 'launch.mp4',
    source_size: 1000,
  });
  t.op('videos.sources.uploaded', { id, source_size: 1000, source_container: 'mp4' });
  return id;
}

/** A version processed to the end: visitors watch it from now on. */
export function readyVersion(
  t: TestTenant,
  videoId: string,
  options: { durationS?: number; tenantId?: string } = {},
): { id: string; jobId: string } {
  const id = queuedVersion(t, videoId, options.tenantId);
  const jobId = ulid();
  t.op('videos.sources.start', { id, job_id: jobId }, SYSTEM_ACTOR);
  t.op(
    'videos.sources.complete',
    {
      id,
      job_id: jobId,
      duration_s: options.durationS ?? 100,
      width: 1280,
      height: 720,
      renditions: [],
      poster_file: 'poster.jpg',
    },
    SYSTEM_ACTOR,
  );
  return { id, jobId };
}

/** A viewing message as the gateway queues it. */
export function viewing(
  embedId: string,
  events: VideoEvent[],
  extra: Partial<Omit<VideoEventsMessage, 'type' | 'body' | 'embedId'>> &
    Partial<Omit<VideoEventsMessage['body'], 'v' | 'events'>> = {},
): VideoEventsMessage {
  const { id, returning, source, device, ...message } = extra;
  return {
    type: 'video-events',
    tenantId: 't_acme',
    embedId,
    at: Date.UTC(2026, 9, 15, 12),
    host: 'shop.example',
    viewer: null,
    contact: null,
    ...message,
    body: {
      v: 1,
      id: id ?? `msg-${ulid()}`,
      returning: returning ?? false,
      source: source ?? 'unknown',
      device: device ?? 'desktop',
      events,
    },
  };
}

export const contact = (t: TestTenant, name: string, email: string): string =>
  t.op('contacts.create', { given_name: name, emails: [{ email }] }).id;
