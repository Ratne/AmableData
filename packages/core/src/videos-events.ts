/**
 * Domain events of the videos module: what a known contact did on a video,
 * each at most once a day per video (and moment, percentage or call to
 * action). They land on the contact's timeline and enroll it in automations.
 */

export interface VideosEventPayloads {
  /** Playback with sound started. */
  'video.play': { contactId: string; videoId: string };
  /** A named second of the video was played. */
  'video.moment_reached': { contactId: string; videoId: string; momentId: string };
  /** 25, 50, 75 or 95 percent of the video was watched. */
  'video.percent_reached': { contactId: string; videoId: string; percent: number };
  'video.completed': { contactId: string; videoId: string };
  'video.cta_clicked': { contactId: string; videoId: string; ctaId: string };
}

export type VideosOutboxEventType = keyof VideosEventPayloads;

export const VIDEOS_OUTBOX_EVENT_TYPES = [
  'video.play',
  'video.moment_reached',
  'video.percent_reached',
  'video.completed',
  'video.cta_clicked',
] as const satisfies readonly VideosOutboxEventType[];

type MissingVideosEvent = Exclude<VideosOutboxEventType, (typeof VIDEOS_OUTBOX_EVENT_TYPES)[number]>;
const videosEventListIsComplete: MissingVideosEvent extends never ? true : never = true;
void videosEventListIsComplete;
