import type { Video, VideoUpload } from '@amable/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { videosClient } from '../../src/features/videos/api/client';

const upload = { source_id: 'mine', upload_id: 'up', part_size: 4 } as VideoUpload;

/** Answers of the server, and what was asked. */
function server(pending: string | null) {
  const calls: string[] = [];
  vi.stubGlobal('window', { location: { origin: 'https://app.example.com' } });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input, 'https://app.example.com');
      calls.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
      const video = { id: 'v1', pending: pending === null ? null : { id: pending } } as Video;
      return Promise.resolve(Response.json(video));
    }),
  );
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('cancelling the upload of a new version', () => {
  it('drops the version being uploaded', async () => {
    const calls = server('mine');
    await videosClient('acme').videos.uploader('v1').cancelUpload(upload);
    expect(calls.map((call) => call.split(' ')[0])).toEqual(['GET', 'DELETE']);
    expect(calls[1]).toContain('/videos/v1/uploads');
    expect(calls[1]).toContain('upload_id=up');
  });

  it('leaves alone the version someone else started meanwhile', async () => {
    const calls = server('theirs');
    await videosClient('acme').videos.uploader('v1').cancelUpload(upload);
    expect(calls.map((call) => call.split(' ')[0])).toEqual(['GET']);
  });
});
