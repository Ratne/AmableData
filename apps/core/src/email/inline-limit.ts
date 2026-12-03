/**
 * Automation and single emails travel whole in a queue message, which holds
 * 128,000 bytes; the rest is for the other fields. Longer ones go in a template.
 */
export const INLINE_EMAIL_MAX_BYTES = 120_000;

export function inlineEmailTooLarge(body: unknown): boolean {
  return new TextEncoder().encode(JSON.stringify(body) ?? '').length > INLINE_EMAIL_MAX_BYTES;
}
