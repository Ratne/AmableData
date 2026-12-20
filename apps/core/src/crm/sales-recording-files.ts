import { ExactReader } from '../forms/files';

const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
const HEAD_BYTES = 1024;

export class SalesRecordingUploadError extends Error {
  constructor(readonly reason: 'size' | 'truncated' | 'content') {
    super(
      reason === 'size'
        ? 'invalid recording size'
        : reason === 'truncated'
          ? 'recording upload ended early'
          : 'file is not a supported audio recording',
    );
    this.name = 'SalesRecordingUploadError';
  }
}

function ascii(bytes: Uint8Array, offset: number, value: string): boolean {
  return [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

function hasMp3Frame(bytes: Uint8Array, offset: number): boolean {
  if (offset + 4 > bytes.length || bytes[offset] !== 0xff) return false;
  const second = bytes[offset + 1] ?? 0;
  const third = bytes[offset + 2] ?? 0;
  const version = (second >> 3) & 3;
  const layer = (second >> 1) & 3;
  const bitrate = (third >> 4) & 15;
  const sampleRate = (third >> 2) & 3;
  return (
    (second & 0xe0) === 0xe0 &&
    version !== 1 &&
    layer !== 0 &&
    bitrate > 0 &&
    bitrate < 15 &&
    sampleRate < 3
  );
}

function mp3FrameOffset(bytes: Uint8Array): number | null {
  if (hasMp3Frame(bytes, 0)) return 0;
  if (bytes.length < 10 || !ascii(bytes, 0, 'ID3')) return null;
  const sizeBytes = bytes.subarray(6, 10);
  if (sizeBytes.length !== 4 || sizeBytes.some((byte) => (byte & 0x80) !== 0)) return null;
  const size =
    ((sizeBytes[0]! << 21) | (sizeBytes[1]! << 14) | (sizeBytes[2]! << 7) | sizeBytes[3]!) >>> 0;
  const footer = (bytes[5]! & 0x10) !== 0 ? 10 : 0;
  const offset = 10 + size + footer;
  return hasMp3Frame(bytes, offset) ? offset : null;
}

interface IsoBox {
  type: string;
  start: number;
  data: number;
  end: number;
}

function boxes(bytes: Uint8Array, start: number, end: number): IsoBox[] | null {
  const result: IsoBox[] = [];
  let offset = start;
  while (offset < end) {
    if (offset + 8 > end) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let size = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    let header = 8;
    if (size === 1) {
      if (offset + 16 > end) return null;
      const extended = view.getBigUint64(offset + 8);
      if (extended > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(extended);
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) return null;
    result.push({ type, start: offset, data: offset + header, end: offset + size });
    offset += size;
  }
  return offset === end ? result : null;
}

function validMp4Audio(bytes: Uint8Array): boolean {
  const root = boxes(bytes, 0, bytes.length);
  if (root === null || !root.some((box) => box.type === 'ftyp')) return false;
  const moov = root.find((box) => box.type === 'moov');
  if (moov === undefined) return false;
  const children = boxes(bytes, moov.data, moov.end);
  if (children === null) return false;
  const tracks = children.filter((box) => box.type === 'trak');
  if (tracks.length === 0) return false;
  let audioTracks = 0;
  for (const track of tracks) {
    const trackBoxes = boxes(bytes, track.data, track.end);
    const media = trackBoxes?.find((box) => box.type === 'mdia');
    const mediaBoxes = media === undefined ? null : boxes(bytes, media.data, media.end);
    const handler = mediaBoxes?.find((box) => box.type === 'hdlr');
    if (handler === undefined || handler.data + 12 > handler.end) return false;
    if (!ascii(bytes, handler.data + 8, 'soun')) return false;
    audioTracks += 1;
  }
  return audioTracks > 0;
}

function validWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44 || !ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WAVE')) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) + 8 !== bytes.length) return false;
  let offset = 12;
  let hasFormat = false;
  let hasData = false;
  while (offset + 8 <= bytes.length) {
    const chunkSize = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const chunkEnd = dataStart + chunkSize;
    if (chunkEnd > bytes.length) return false;
    if (ascii(bytes, offset, 'fmt ')) hasFormat = chunkSize >= 16;
    if (ascii(bytes, offset, 'data')) hasData = chunkSize > 0;
    offset = chunkEnd + (chunkSize % 2);
  }
  return hasFormat && hasData && offset === bytes.length;
}

export function validSalesRecording(bytes: Uint8Array, contentType: string): boolean {
  if (bytes.length < 12 || bytes.length > MAX_RECORDING_BYTES) return false;
  if (contentType === 'audio/mpeg') return mp3FrameOffset(bytes) !== null;
  if (contentType === 'audio/mp4') return validMp4Audio(bytes);
  if (contentType === 'audio/wav') return validWav(bytes);
  return false;
}

function validHead(bytes: Uint8Array, contentType: string): boolean {
  if (contentType === 'audio/mpeg') return ascii(bytes, 0, 'ID3') || hasMp3Frame(bytes, 0);
  if (contentType === 'audio/mp4') return ascii(bytes, 4, 'ftyp');
  if (contentType === 'audio/wav') return ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE');
  return false;
}

function exactLengthStream(size: number): {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
} {
  if (typeof FixedLengthStream !== 'undefined') return new FixedLengthStream(size);
  let written = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      written += chunk.byteLength;
      if (written > size) throw new SalesRecordingUploadError('size');
      controller.enqueue(chunk);
    },
    flush() {
      if (written !== size) throw new SalesRecordingUploadError('truncated');
    },
  });
}

export async function uploadSalesRecording(
  bucket: R2Bucket,
  key: string,
  body: ReadableStream<Uint8Array> | null,
  size: number,
  contentType: string,
): Promise<string> {
  if (!Number.isInteger(size) || size < 12 || size > MAX_RECORDING_BYTES) {
    throw new SalesRecordingUploadError('size');
  }
  if (body === null) throw new SalesRecordingUploadError('truncated');
  const reader = new ExactReader(body.getReader());
  const head = await reader.take(Math.min(size, HEAD_BYTES));
  if (head.length < Math.min(size, HEAD_BYTES)) throw new SalesRecordingUploadError('truncated');
  if (!validHead(head, contentType)) throw new SalesRecordingUploadError('content');

  const { readable, writable } = exactLengthStream(size);
  const writer = writable.getWriter();
  const put = bucket.put(key, readable, { httpMetadata: { contentType } });
  try {
    const pump = (async () => {
      await writer.write(head);
      await reader.pipe(size - head.length, (chunk) => writer.write(chunk));
      if (!(await reader.ended())) throw new SalesRecordingUploadError('size');
      await writer.close();
    })().catch(async (error: unknown) => {
      await writer.abort(error).catch(() => undefined);
      throw error;
    });
    await Promise.all([pump, put]);
    const object = await bucket.get(key);
    if (object === null || object.size !== size) throw new SalesRecordingUploadError('truncated');
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.length !== size) throw new SalesRecordingUploadError('truncated');
    if (!validSalesRecording(bytes, contentType)) throw new SalesRecordingUploadError('content');
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch (error) {
    await bucket.delete(key).catch(() => undefined);
    throw error;
  }
}
