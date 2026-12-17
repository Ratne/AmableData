import type { MediaPart } from '@amable/api-types';
import { TenantApiError } from '../../../lib/tenant-api';
import type { MediaFile } from '../api/types';

const ATTEMPTS = 4;

/** Worth another try: the network dropped, the server is busy or failing. */
export const retryable = (error: unknown): boolean =>
  !(error instanceof TenantApiError) || error.status === 429 || error.status >= 500;

async function attempt<T>(run: () => Promise<T>, signal: AbortSignal, wait: number): Promise<T> {
  for (let n = 1; ; n += 1) {
    try {
      return await run();
    } catch (error) {
      if (signal.aborted || n === ATTEMPTS || !retryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait * 2 ** (n - 1)));
      signal.throwIfAborted();
    }
  }
}

/**
 * Multipart upload protocol of the media library (`media.*` of the landing
 * client), also used by the lesson files of the courses.
 */
export interface PartUploader<U extends { readonly part_size: number }, R> {
  startUpload(input: { filename: string; size: number }): Promise<U>;
  sendPart(upload: U, part: number, chunk: Blob, signal: AbortSignal): Promise<MediaPart>;
  completeUpload(
    upload: U,
    filename: string,
    parts: readonly MediaPart[],
    folderId: string | null,
  ): Promise<R>;
  cancelUpload(upload: U): Promise<unknown>;
}

/**
 * A resumable upload (lesson videos): the open upload and the parts already
 * stored, filled in as they are sent. With it a failure keeps the upload open,
 * sending the same file again goes on after the last stored part, and
 * cancelling is up to the caller.
 */
export interface UploadState<U> {
  upload: U | null;
  parts: MediaPart[];
}

/**
 * Sends a file of any type in parts, one at a time: a dropped connection only
 * repeats its part. Cancelling (or failing) frees the parts already stored,
 * unless a `state` keeps the upload to resume it.
 */
export async function uploadFile<U extends { readonly part_size: number }, R = MediaFile>(
  media: PartUploader<U, R>,
  file: File,
  options: {
    signal: AbortSignal;
    onProgress: (fraction: number) => void;
    retryWaitMs?: number;
    /** Folder of the Files section (null: unfiled). */
    folderId?: string | null;
    state?: UploadState<U>;
  },
): Promise<R> {
  const { signal, onProgress, retryWaitMs = 1000, folderId = null, state } = options;
  signal.throwIfAborted();
  const upload =
    state?.upload ?? (await media.startUpload({ filename: file.name, size: file.size }));
  if (state !== undefined) state.upload = upload;
  try {
    const parts: MediaPart[] = state?.parts ?? [];
    for (let at = parts.length * upload.part_size; at < file.size; at += upload.part_size) {
      signal.throwIfAborted();
      const chunk = file.slice(at, at + upload.part_size);
      parts.push(
        await attempt(
          () => media.sendPart(upload, parts.length + 1, chunk, signal),
          signal,
          retryWaitMs,
        ),
      );
      onProgress(Math.min(1, (at + chunk.size) / file.size));
    }
    return await attempt(() => media.completeUpload(upload, file.name, parts, folderId), signal, retryWaitMs);
  } catch (error) {
    if (state === undefined) void media.cancelUpload(upload).catch(() => undefined);
    throw error;
  }
}
