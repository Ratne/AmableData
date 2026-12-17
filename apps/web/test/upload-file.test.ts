import { describe, expect, it, vi } from 'vitest';
import { uploadFile, type UploadState } from '../src/features/landing/lib/upload-file';
import type { MediaFile } from '../src/features/landing/api/types';
import { TenantApiError } from '../src/lib/tenant-api';

const upload = { file: '01HXMEDIA00000000000000000.zip', upload_id: 'up', part_size: 4 };
const saved = { id: '01HXMEDIA00000000000000000' } as MediaFile;

function fakeMedia(failures: unknown[] = []) {
  const sent: string[] = [];
  return {
    sent,
    startUpload: vi.fn(() => Promise.resolve(upload)),
    sendPart: vi.fn(async (_upload: unknown, part: number, chunk: Blob) => {
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      sent.push(await chunk.text());
      return { part, etag: `e${String(part)}` };
    }),
    completeUpload: vi.fn(() => Promise.resolve(saved)),
    cancelUpload: vi.fn(() => Promise.resolve(undefined)),
  };
}
const file = () => new File(['abcdefghij'], 'a.zip');
const options = (signal = new AbortController().signal) => ({
  signal,
  onProgress: vi.fn(),
  retryWaitMs: 0,
});

describe('uploadFile', () => {
  it('sends the parts in order and completes with their tags', async () => {
    const media = fakeMedia();
    const opts = options();
    expect(await uploadFile(media, file(), opts)).toBe(saved);
    expect(media.sent).toEqual(['abcd', 'efgh', 'ij']);
    expect(media.completeUpload).toHaveBeenCalledWith(upload, 'a.zip', [
      { part: 1, etag: 'e1' },
      { part: 2, etag: 'e2' },
      { part: 3, etag: 'e3' },
    ], null);
    expect(opts.onProgress.mock.calls.map(([p]) => p)).toEqual([0.4, 0.8, 1]);
    expect(media.cancelUpload).not.toHaveBeenCalled();
  });

  it('puts the file in the folder it was sent to', async () => {
    const media = fakeMedia();
    await uploadFile(media, file(), { ...options(), folderId: 'F1' });
    expect(media.completeUpload).toHaveBeenCalledWith(upload, 'a.zip', expect.any(Array), 'F1');
  });

  it('repeats only the part that failed on a dropped connection or a busy server', async () => {
    const media = fakeMedia([
      undefined,
      new TypeError('Failed to fetch'),
      new TenantApiError(503, 'busy', null, []),
    ]);
    await uploadFile(media, file(), options());
    expect(media.sent).toEqual(['abcd', 'efgh', 'ij']);
    expect(media.sendPart).toHaveBeenCalledTimes(5);
  });

  it('gives up at once on a refusal, after a few network failures, and when cancelled', async () => {
    const refused = fakeMedia([new TenantApiError(403, 'forbidden', null, [])]);
    await expect(uploadFile(refused, file(), options())).rejects.toMatchObject({ status: 403 });
    expect(refused.sendPart).toHaveBeenCalledTimes(1);
    expect(refused.cancelUpload).toHaveBeenCalledWith(upload);

    const offline = fakeMedia(Array.from({ length: 9 }, () => new TypeError('offline')));
    await expect(uploadFile(offline, file(), options())).rejects.toThrow('offline');
    expect(offline.sendPart).toHaveBeenCalledTimes(4);

    const abort = new AbortController();
    const cancelled = fakeMedia();
    cancelled.sendPart.mockImplementationOnce(() => {
      abort.abort();
      return Promise.resolve({ part: 1, etag: 'e1' });
    });
    await expect(uploadFile(cancelled, file(), options(abort.signal))).rejects.toThrow();
    expect(cancelled.sendPart).toHaveBeenCalledTimes(1);
    expect(cancelled.completeUpload).not.toHaveBeenCalled();
    expect(cancelled.cancelUpload).toHaveBeenCalled();
  });

  it('keeps a resumable upload open on failure and goes on after the last stored part', async () => {
    // Part 2 fails four times (every automatic try), then works.
    const offline = () => new TypeError('offline');
    const media = fakeMedia([undefined, offline(), offline(), offline(), offline()]);
    const state = { upload: null, parts: [] } as UploadState<typeof upload>;
    await expect(uploadFile(media, file(), { ...options(), state })).rejects.toThrow('offline');
    expect(media.cancelUpload).not.toHaveBeenCalled();
    expect(state.upload).toBe(upload);
    expect(state.parts).toEqual([{ part: 1, etag: 'e1' }]);

    const opts = options();
    expect(await uploadFile(media, file(), { ...opts, state })).toBe(saved);
    expect(media.startUpload).toHaveBeenCalledTimes(1);
    // Part 1 is not sent again: the bytes go on from offset 4 with part number 2.
    expect(media.sent).toEqual(['abcd', 'efgh', 'ij']);
    expect(media.sendPart.mock.calls.slice(-2).map(([, part]) => part)).toEqual([2, 3]);
    expect(media.completeUpload).toHaveBeenCalledWith(
      upload,
      'a.zip',
      [
        { part: 1, etag: 'e1' },
        { part: 2, etag: 'e2' },
        { part: 3, etag: 'e3' },
      ],
      null,
    );
    expect(opts.onProgress.mock.calls.map(([p]) => p)).toEqual([0.8, 1]);
  });

  it('completes again without sending parts when only the completion failed', async () => {
    const media = fakeMedia();
    media.completeUpload.mockRejectedValueOnce(new TenantApiError(400, 'bad', null, []));
    const state = { upload: null, parts: [] } as UploadState<typeof upload>;
    await expect(uploadFile(media, file(), { ...options(), state })).rejects.toMatchObject({
      status: 400,
    });
    expect(state.parts).toHaveLength(3);
    expect(await uploadFile(media, file(), { ...options(), state })).toBe(saved);
    expect(media.sendPart).toHaveBeenCalledTimes(3);
    expect(media.completeUpload).toHaveBeenCalledTimes(2);
    expect(media.cancelUpload).not.toHaveBeenCalled();
  });
});
