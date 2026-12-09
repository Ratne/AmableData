import type { MediaPart } from '@amable/api-types';
import { TenantApiError } from '../../../lib/tenant-api';
import type { LandingClient } from '../api/client';
import type { MediaFile } from '../api/types';

const ATTEMPTS = 4;

/** Worth another try: the network dropped, the server is busy or failing. */
const retryable = (error: unknown): boolean =>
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
 * Sends a file of any type in parts, one at a time: a dropped connection only
 * repeats its part. Cancelling (or failing) frees the parts already stored.
 */
export async function uploadFile(
  media: Pick<
    LandingClient['media'],
    'startUpload' | 'sendPart' | 'completeUpload' | 'cancelUpload'
  >,
  file: File,
  options: {
    signal: AbortSignal;
    onProgress: (fraction: number) => void;
    retryWaitMs?: number;
    /** Folder of the Files section (null: unfiled). */
    folderId?: string | null;
  },
): Promise<MediaFile> {
  const { signal, onProgress, retryWaitMs = 1000, folderId = null } = options;
  signal.throwIfAborted();
  const upload = await media.startUpload({ filename: file.name, size: file.size });
  try {
    const parts: MediaPart[] = [];
    for (let at = 0; at < file.size; at += upload.part_size) {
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
    void media.cancelUpload(upload).catch(() => undefined);
    throw error;
  }
}
