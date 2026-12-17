import type { CourseVideoContainer } from '@amable/api-types';

/**
 * Helpers of the lesson videos shared by the admin routes and the transcode
 * gateway: container detection, HLS playlists, ranged reads of R2 objects.
 * The HLS serving helpers live in `@amable/portal`: the portal video route of
 * the edge uses the same ones.
 */
export { hlsContentType, rangedObject, rewritePlaylist } from '@amable/portal';

const ascii = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));

/** QuickTime files without `ftyp` start with one of these atoms. */
const QUICKTIME_ATOMS = new Set(['moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

/**
 * Container of an uploaded video from its first bytes (never from the name):
 * ISO BMFF `ftyp` (brand `qt  ` = mov, image and audio-only brands refused),
 * older QuickTime atoms, EBML with DocType `webm` or `matroska`.
 */
export function detectVideoContainer(head: Uint8Array): CourseVideoContainer | null {
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    const header = ascii(head, 4, 256);
    if (header.includes('webm')) return 'webm';
    if (header.includes('matroska')) return 'mkv';
    return null;
  }
  if (head.length < 12) return null;
  const box = ascii(head, 4, 8);
  if (box === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (/^(avi|hei|hev|mif|msf|m4a|m4b|m4p|crx)/i.test(brand)) return null;
    return brand === 'qt  ' ? 'mov' : 'mp4';
  }
  return QUICKTIME_ATOMS.has(box) ? 'mov' : null;
}

export const VIDEO_CONTAINER_TYPES: Readonly<Record<CourseVideoContainer, string>> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
};
