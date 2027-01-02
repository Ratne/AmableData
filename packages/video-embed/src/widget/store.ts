/**
 * What the player remembers in the browser, always under the public id of the
 * video: the position, the furthest second, countdowns. Nothing is read or
 * written where storage is refused (`data-amable-consent="none"`, private
 * windows, the preview of the editor): everything then lasts for the page.
 */
export class Store {
  readonly #memory = new Map<string, string>();
  readonly #keep: boolean;

  constructor(keep: boolean) {
    this.#keep = keep;
  }

  get(key: string): string | null {
    if (this.#keep) {
      try {
        const value = localStorage.getItem(key);
        if (value !== null) return value;
      } catch {
        // Refused by the browser: memory.
      }
    }
    return this.#memory.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.#memory.set(key, value);
    if (!this.#keep) return;
    try {
      localStorage.setItem(key, value);
    } catch {
      // Refused or full: memory.
    }
  }

  remove(key: string): void {
    this.#memory.delete(key);
    if (!this.#keep) return;
    try {
      localStorage.removeItem(key);
    } catch {
      // Refused.
    }
  }

  number(key: string): number | null {
    const value = Number.parseFloat(this.get(key) ?? '');
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  /** Random id of this browser; null when nothing may be kept. */
  viewer(): string | null {
    if (!this.#keep) return null;
    const known = this.get(VIEWER_KEY);
    if (known !== null && /^[A-Za-z0-9_-]{16,40}$/.test(known)) return known;
    const fresh = randomId();
    this.set(VIEWER_KEY, fresh);
    return fresh;
  }
}

const VIEWER_KEY = 'av:viewer';

export const keys = {
  position: (id: string) => `av:pos:${id}`,
  /** Present from the visit after one with at least 30 seconds watched. */
  returning: (id: string) => `av:ret:${id}`,
  reached: (id: string) => `av:rev:${id}`,
  listened: (id: string) => `av:snd:${id}`,
  /** Forms already sent, so that they do not cover the video again. */
  sent: (id: string) => `av:sent:${id}`,
  countdown: (id: string, cta: string) => `av:cd:${id}:${cta}`,
};

/** 128 random bits; not `crypto.randomUUID`, missing on pages without HTTPS. */
export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
