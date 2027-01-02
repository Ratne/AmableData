/** Times of a video in the editor: `1:05`, `1:02:05`, with tenths only when they are there. */

export function formatTime(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const whole = Math.floor(tenths / 10);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, '0');
  const tail = tenths % 10 === 0 ? '' : `.${String(tenths % 10)}`;
  return h > 0
    ? `${String(h)}:${String(m).padStart(2, '0')}:${s}${tail}`
    : `${String(m)}:${s}${tail}`;
}

/** Seconds of `90`, `1:30`, `1:02:05` or `1:30,5`; null when it is not a time. */
export function parseTime(text: string): number | null {
  const match = /^(?:(?:(\d{1,2}):)?(\d{1,4}):)?(\d{1,5})(?:[.,](\d))?$/.exec(text.trim());
  if (match === null) return null;
  const [, h, m, s, tenth] = match;
  // `1:75` is a typo, `75` alone is not.
  if (m !== undefined && Number(s) > 59) return null;
  if (h !== undefined && Number(m) > 59) return null;
  const total = Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s) + Number(tenth ?? 0) / 10;
  return total > 86_400 ? null : total;
}
