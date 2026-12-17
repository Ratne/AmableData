import { describe, expect, it } from 'vitest';
import { purgeDate, purgeDue } from '../../src/features/courses/lib/trash';

const T1 = '2026-12-01T10:00:00.000Z';

describe('trash', () => {
  it('purges 30 days after the delete', () => {
    expect(purgeDate(T1)).toBe('2026-12-31T10:00:00.000Z');
  });

  it('stops offering the restore once the 30 days are over, like the server (404)', () => {
    const purge = Date.parse('2026-12-31T10:00:00.000Z');
    expect(purgeDue(T1, purge - 1)).toBe(false);
    expect(purgeDue(T1, purge)).toBe(false);
    expect(purgeDue(T1, purge + 1)).toBe(true);
  });
});
