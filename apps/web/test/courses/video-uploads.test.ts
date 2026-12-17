import type { CourseVideoDetail, CourseVideoUpload } from '@amable/api-types';
import { describe, expect, it, vi } from 'vitest';
import {
  cancelVideoUpload,
  retryVideoUpload,
  startVideoUpload,
  videoTransferKey,
  videoTransfers,
} from '../../src/features/courses/lib/video-uploads';
import { TenantApiError } from '../../src/lib/tenant-api';

const upload: CourseVideoUpload = {
  video_id: '01HXVIDEO000000000000000000',
  upload_id: 'up',
  part_size: 4,
  replaced_id: null,
};
const queued = { id: upload.video_id, status: 'queued' } as CourseVideoDetail;

/** Server side of the upload: parts fail as listed (undefined = works). */
function fakeServer(failures: unknown[] = []) {
  const sent: string[] = [];
  let started: (() => void) | null = null;
  return {
    sent,
    /** Holds the start until `release()` (to cancel while starting). */
    holdStart() {
      this.startUpload.mockImplementationOnce(
        () => new Promise((resolve) => (started = () => resolve(upload))),
      );
      return () => started?.();
    },
    startUpload: vi.fn((_input: { filename: string; size: number }) => Promise.resolve(upload)),
    sendPart: vi.fn(
      async (_upload: CourseVideoUpload, part: number, chunk: Blob, signal: AbortSignal) => {
        signal.throwIfAborted();
        const failure = failures.shift();
        if (failure !== undefined) throw failure;
        sent.push(await chunk.text());
        return { part, etag: `e${String(part)}` };
      },
    ),
    completeUpload: vi.fn(
      (_upload: CourseVideoUpload, _filename: string, _parts: readonly unknown[]) =>
        Promise.resolve(queued),
    ),
    cancelUpload: vi.fn((_upload: CourseVideoUpload) => Promise.resolve(undefined)),
  };
}

function start(lessonId: string, server: ReturnType<typeof fakeServer>) {
  const events = {
    onUploaded: vi.fn((_video: CourseVideoDetail) => Promise.resolve()),
    onChanged: vi.fn(),
    discard: vi.fn((_videoId: string) => Promise.resolve()),
  };
  startVideoUpload({
    lessonId,
    locale: 'en',
    file: new File(['abcdefghij'], 'lesson.mp4'),
    uploader: server,
    retryWaitMs: 0,
    ...events,
  });
  const key = videoTransferKey(lessonId, 'en');
  const transfer = () => videoTransfers().find((item) => item.key === key);
  return { ...events, key, transfer };
}

const offline = () => new TypeError('Failed to fetch');

describe('video uploads in progress', () => {
  it('sends the parts with progress and hands over the queued video', async () => {
    const server = fakeServer();
    const run = start('L1', server);
    expect(run.transfer()).toMatchObject({ name: 'lesson.mp4', size: 10, error: null });
    await vi.waitFor(() => expect(run.onUploaded).toHaveBeenCalledWith(queued));
    expect(server.sent).toEqual(['abcd', 'efgh', 'ij']);
    expect(server.completeUpload.mock.calls[0]?.[2]).toHaveLength(3);
    expect(run.transfer()).toBeUndefined();
    expect(server.cancelUpload).not.toHaveBeenCalled();
  });

  it('stops on a part that keeps failing and resumes from it without starting again', async () => {
    // Part 2 fails on every automatic try.
    const server = fakeServer([undefined, offline(), offline(), offline(), offline()]);
    const run = start('L2', server);
    await vi.waitFor(() => expect(run.transfer()?.error).toBeInstanceOf(TypeError));
    expect(run.transfer()).toMatchObject({ resumable: true, progress: 0.4 });
    expect(server.cancelUpload).not.toHaveBeenCalled();
    expect(run.onChanged).not.toHaveBeenCalled();

    retryVideoUpload(run.key);
    expect(run.transfer()?.error).toBeNull();
    await vi.waitFor(() => expect(run.onUploaded).toHaveBeenCalled());
    expect(server.startUpload).toHaveBeenCalledTimes(1);
    expect(server.sent).toEqual(['abcd', 'efgh', 'ij']);
  });

  it('cannot resume a refused upload: the server already dropped it, dismissing just forgets it', async () => {
    const server = fakeServer([new TenantApiError(409, 'upload_not_found', null, [])]);
    const run = start('L3', server);
    await vi.waitFor(() => expect(run.transfer()?.error).toBeInstanceOf(TenantApiError));
    expect(run.transfer()?.resumable).toBe(false);
    expect(run.onChanged).toHaveBeenCalledTimes(1);

    retryVideoUpload(run.key);
    expect(server.sendPart).toHaveBeenCalledTimes(1);
    cancelVideoUpload(run.key);
    expect(run.transfer()).toBeUndefined();
    await vi.waitFor(() => expect(server.cancelUpload).toHaveBeenCalledWith(upload));
  });

  it('cancelling a running upload stops it, then frees the stored parts', async () => {
    const server = fakeServer();
    server.sendPart.mockImplementationOnce(
      (_upload, _part, _chunk, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        ),
    );
    const run = start('L4', server);
    await vi.waitFor(() => expect(server.sendPart).toHaveBeenCalledTimes(1));
    cancelVideoUpload(run.key);
    expect(run.transfer()).toBeUndefined();
    await vi.waitFor(() => expect(server.cancelUpload).toHaveBeenCalledWith(upload));
    expect(run.onChanged).toHaveBeenCalledTimes(1);
    expect(run.onUploaded).not.toHaveBeenCalled();
    expect(server.completeUpload).not.toHaveBeenCalled();
  });

  it('cancelling while the upload starts frees it as soon as the server answers', async () => {
    const server = fakeServer();
    const release = server.holdStart();
    const run = start('L5', server);
    await vi.waitFor(() => expect(server.startUpload).toHaveBeenCalledTimes(1));
    cancelVideoUpload(run.key);
    expect(server.cancelUpload).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(server.cancelUpload).toHaveBeenCalledWith(upload));
    expect(server.sendPart).not.toHaveBeenCalled();
  });

  it('a cancel that arrives while the parts are joined sends the new video to the trash', async () => {
    const server = fakeServer();
    const joined: { resolve?: () => void } = {};
    server.completeUpload.mockImplementationOnce(
      () => new Promise((resolve) => (joined.resolve = () => resolve(queued))),
    );
    const run = start('L7', server);
    await vi.waitFor(() => expect(server.completeUpload).toHaveBeenCalledTimes(1));
    cancelVideoUpload(run.key);
    joined.resolve?.();
    await vi.waitFor(() => expect(run.discard).toHaveBeenCalledWith(queued.id));
    expect(server.cancelUpload).not.toHaveBeenCalled();
    expect(run.onUploaded).not.toHaveBeenCalled();
    expect(run.onChanged).toHaveBeenCalledTimes(1);
  });

  it('keeps the row until the page has read the new state', async () => {
    const server = fakeServer();
    const refreshed: { resolve?: () => void } = {};
    const run = start('L8', server);
    run.onUploaded.mockImplementationOnce(
      () => new Promise<void>((resolve) => (refreshed.resolve = resolve)),
    );
    await vi.waitFor(() => expect(run.onUploaded).toHaveBeenCalledTimes(1));
    expect(run.transfer()).toMatchObject({ progress: 1, error: null });
    refreshed.resolve?.();
    await vi.waitFor(() => expect(run.transfer()).toBeUndefined());
  });

  it('keeps one upload per lesson language: a new one replaces a stopped one only', async () => {
    const server = fakeServer([offline(), offline(), offline(), offline()]);
    const run = start('L6', server);
    // Ignored while the first one is sending.
    start('L6', server);
    await vi.waitFor(() => expect(run.transfer()?.resumable).toBe(true));
    expect(server.startUpload).toHaveBeenCalledTimes(1);

    const next = start('L6', server);
    await vi.waitFor(() => expect(next.onUploaded).toHaveBeenCalled());
    expect(server.cancelUpload).toHaveBeenCalledTimes(1);
    expect(server.startUpload).toHaveBeenCalledTimes(2);
  });
});
