import type { Locale } from '@amable/i18n/client';
import { useMemo, useSyncExternalStore } from 'react';
import {
  retryable,
  uploadFile,
  type PartUploader,
  type UploadState,
} from '../../landing/lib/upload-file';

/**
 * Video uploads in progress, one per lesson language (or per video of the
 * Videos module, with its id as `lessonId`). They live outside the
 * pages (a 10 GB upload takes a while): leaving the lesson and coming back
 * shows them again. A part that keeps failing stops the upload without
 * losing it: "retry" goes on from the parts already stored, "cancel" frees
 * them on the server.
 */

/** What the two kinds of video have in common. */
type OpenUpload = { readonly part_size: number };
type UploadedVideo = { readonly id: string };

export type VideoUploader = PartUploader<OpenUpload, UploadedVideo>;

export interface VideoTransfer {
  readonly key: string;
  readonly lessonId: string;
  readonly locale: Locale | null;
  readonly name: string;
  readonly size: number;
  /** 0..1, after each part. */
  readonly progress: number;
  /** Why sending stopped (null while sending). */
  readonly error: unknown;
  /** The error is worth another try: retrying goes on from the stored parts. */
  readonly resumable: boolean;
}

interface Entry {
  transfer: VideoTransfer;
  readonly file: File;
  readonly uploader: VideoUploader;
  readonly state: UploadState<OpenUpload>;
  readonly retryWaitMs: number | undefined;
  /** Sends a video to the trash (a cancel that arrives once the parts are joined). */
  readonly discard: (videoId: string) => Promise<unknown>;
  /** Refreshes what the page shows; the row stays until it is done. */
  onUploaded(video: UploadedVideo): Promise<unknown>;
  /** The server state of the slot changed (cancelled, refused). */
  readonly onChanged: () => void;
  abort: AbortController | null;
  /** Set once the parts are joined: the video is waiting for its processing. */
  video: UploadedVideo | null;
  cancelled: boolean;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let snapshot: readonly VideoTransfer[] = [];

const warnBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();
let warning = false;

function emit(): void {
  snapshot = [...entries.values()].map((entry) => entry.transfer);
  // A stopped upload that can resume lives only in this page: leaving loses it too.
  const busy = snapshot.some((transfer) => transfer.error === null || transfer.resumable);
  if (typeof window !== 'undefined' && busy !== warning) {
    if (busy) window.addEventListener('beforeunload', warnBeforeLeaving);
    else window.removeEventListener('beforeunload', warnBeforeLeaving);
  }
  warning = busy;
  for (const listener of listeners) listener();
}

function update(entry: Entry, next: Partial<VideoTransfer>): void {
  if (entries.get(entry.transfer.key) !== entry) return;
  entry.transfer = { ...entry.transfer, ...next };
  emit();
}

function drop(entry: Entry): void {
  if (entries.get(entry.transfer.key) === entry) entries.delete(entry.transfer.key);
  emit();
}

/** Frees what the server stored: the parts, or the video once they are joined (to the trash). */
async function release(entry: Entry): Promise<void> {
  const upload = entry.state.upload;
  if (entry.video !== null) await entry.discard(entry.video.id).catch(() => undefined);
  else if (upload !== null) await entry.uploader.cancelUpload(upload).catch(() => undefined);
  entry.onChanged();
}

async function run(entry: Entry): Promise<void> {
  const abort = new AbortController();
  entry.abort = abort;
  update(entry, { error: null, resumable: false });
  try {
    const video = await uploadFile(entry.uploader, entry.file, {
      signal: abort.signal,
      state: entry.state,
      onProgress: (progress) => update(entry, { progress }),
      ...(entry.retryWaitMs === undefined ? {} : { retryWaitMs: entry.retryWaitMs }),
    });
    entry.abort = null;
    entry.video = video;
    // Cancelled while the parts were being joined (that call cannot be stopped).
    if (entry.cancelled) {
      await release(entry);
      return;
    }
    await entry.onUploaded(video).catch(() => undefined);
    drop(entry);
  } catch (error) {
    entry.abort = null;
    if (entry.cancelled) {
      await release(entry);
      return;
    }
    update(entry, { error, resumable: retryable(error) });
    // Refused (too large, not a video, upload gone): the server already moved the video.
    if (!retryable(error)) entry.onChanged();
  }
}

export const videoTransferKey = (lessonId: string, locale: Locale | null): string =>
  `${lessonId}:${locale ?? ''}`;

/**
 * Starts sending a video to a lesson language. A stopped upload of the same
 * language is cancelled first (the server would discard it anyway).
 */
export function startVideoUpload(input: {
  lessonId: string;
  locale: Locale | null;
  file: File;
  uploader: VideoUploader;
  discard: (videoId: string) => Promise<unknown>;
  onUploaded(video: UploadedVideo): Promise<unknown>;
  onChanged: () => void;
  /** Tests only: wait between the automatic retries of a part. */
  retryWaitMs?: number;
}): void {
  const key = videoTransferKey(input.lessonId, input.locale);
  const current = entries.get(key);
  if (current !== undefined) {
    if (current.transfer.error === null) return;
    cancelVideoUpload(key);
  }
  const entry: Entry = {
    transfer: {
      key,
      lessonId: input.lessonId,
      locale: input.locale,
      name: input.file.name,
      size: input.file.size,
      progress: 0,
      error: null,
      resumable: false,
    },
    file: input.file,
    uploader: input.uploader,
    state: { upload: null, parts: [] },
    retryWaitMs: input.retryWaitMs,
    discard: input.discard,
    onUploaded: input.onUploaded,
    onChanged: input.onChanged,
    abort: null,
    video: null,
    cancelled: false,
  };
  entries.set(key, entry);
  void run(entry);
}

/** Goes on from the stored parts after a failure worth another try. */
export function retryVideoUpload(key: string): void {
  const entry = entries.get(key);
  if (entry === undefined || entry.abort !== null || !entry.transfer.resumable) return;
  void run(entry);
}

/** Stops sending (or forgets a failed upload) and frees what the server stored. */
export function cancelVideoUpload(key: string): void {
  const entry = entries.get(key);
  if (entry === undefined) return;
  entry.cancelled = true;
  drop(entry);
  // A running upload frees the parts once it has stopped (also when cancelled while starting).
  if (entry.abort !== null) entry.abort.abort();
  else void release(entry);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every upload in progress or stopped (a new array after each change). */
export function videoTransfers(): readonly VideoTransfer[] {
  return snapshot;
}

/** Uploads of one lesson, by language key. */
export function useVideoTransfers(lessonId: string): ReadonlyMap<string, VideoTransfer> {
  const transfers = useSyncExternalStore(subscribe, videoTransfers, videoTransfers);
  return useMemo(
    () =>
      new Map(
        transfers
          .filter((transfer) => transfer.lessonId === lessonId)
          .map((transfer) => [transfer.key, transfer]),
      ),
    [transfers, lessonId],
  );
}
