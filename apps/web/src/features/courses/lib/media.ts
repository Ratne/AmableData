/**
 * Cover images: the API stores the media library file name (`image_file`),
 * the media picker works with public URLs (`<edge>/m/<slug>/<file>`).
 */

const FILE_RE = /^[A-Za-z0-9]{10,40}\.[a-z0-9]{2,5}$/;

/** File name of a public media URL of this workspace, or null for any other address. */
export function mediaFileOf(url: string, slug: string): string | null {
  const text = url.trim();
  if (text === '') return null;
  let path: string;
  try {
    path = new URL(text, 'https://app.invalid').pathname;
  } catch {
    return null;
  }
  const prefix = `/m/${slug}/`;
  if (!path.startsWith(prefix)) return null;
  const file = path.slice(prefix.length);
  return FILE_RE.test(file) ? file : null;
}

/** Base of the public media URLs (`…/m/<slug>/`), learnt from any one of them. */
export function mediaBaseOf(url: string): string | null {
  const cut = url.lastIndexOf('/');
  return cut < 0 ? null : url.slice(0, cut + 1);
}

/** Text of the cover field: the public URL, or the bare file name when the base is unknown. */
export function coverInputValue(file: string | null, base: string | null): string {
  if (file === null) return '';
  return base === null ? file : `${base}${file}`;
}

/**
 * `image_file` to send for what the admin typed or picked: empty clears the
 * cover; a public URL of this workspace's library or a bare library file name
 * sets it (the server checks that it is a live image); anything else is refused.
 */
export function coverFileFromInput(
  text: string,
  slug: string,
): { ok: true; file: string | null } | { ok: false } {
  if (text.trim() === '') return { ok: true, file: null };
  // The bare name the field shows when the public base is unknown (the server checks the file).
  if (FILE_RE.test(text.trim())) return { ok: true, file: text.trim() };
  const file = mediaFileOf(text, slug);
  return file === null ? { ok: false } : { ok: true, file };
}

/**
 * `image_file` part of a create / update body for the cover field: nothing
 * while untouched (`text` null keeps the saved cover), invalid for an address
 * outside the media library.
 */
export function coverPatch(
  text: string | null,
  slug: string,
): { valid: boolean; patch: { image_file?: string | null } } {
  if (text === null) return { valid: true, patch: {} };
  const result = coverFileFromInput(text, slug);
  return result.ok
    ? { valid: true, patch: { image_file: result.file } }
    : { valid: false, patch: {} };
}
