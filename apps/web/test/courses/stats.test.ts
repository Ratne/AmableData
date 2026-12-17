import { describe, expect, it } from 'vitest';
import { coursesClient } from '../../src/features/courses/api/client';
import {
  barPercent,
  formatWatched,
  isStudentSort,
  sharePercent,
  studentsFilter,
} from '../../src/features/courses/lib/stats';

describe('course statistics helpers', () => {
  it('formats the time watched for people', () => {
    expect([0, 0.4, 44.6, 59.4, 60, 719, 3599, 3600, 3660, 7325].map(formatWatched)).toEqual([
      '0 s',
      '0 s',
      '45 s',
      '59 s',
      '1 min',
      '11 min',
      '59 min',
      '1 h',
      '1 h 1 min',
      '2 h 2 min',
    ]);
    expect(formatWatched(-5)).toBe('0 s');
  });

  it('turns the table sort and the search into the API filter', () => {
    expect(studentsFilter('  ada ', { columnId: 'progress', direction: 'asc' })).toEqual({
      q: 'ada',
      sort: 'progress',
      direction: 'asc',
    });
    // Columns the API cannot sort on fall back to the default sort.
    expect(studentsFilter('', { columnId: 'name', direction: 'desc' })).toEqual({
      sort: 'last_activity',
      direction: 'desc',
    });
    expect(['last_activity', 'progress', 'watched', 'name'].map(isStudentSort)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it('sizes the report bars on the enrolled students', () => {
    expect(barPercent(3, 4)).toBe(75);
    expect(barPercent(1, 3)).toBe(33);
    expect(barPercent(5, 4)).toBe(100);
    expect(barPercent(2, 0)).toBe(0);
    expect(barPercent(0, 10)).toBe(0);
  });

  it('rounds the share of students down, so 100% means every one', () => {
    expect(sharePercent(199, 200)).toBe(99);
    expect(sharePercent(200, 200)).toBe(100);
    expect(sharePercent(1, 3)).toBe(33);
    expect(sharePercent(1, 0)).toBe(0);
  });

  it('builds the CSV download URL of the searched list', () => {
    const api = coursesClient('acme');
    expect(api.stats.studentsExportUrl('C1', undefined)).toBe(
      '/api/v2/t/acme/courses/C1/students/export',
    );
    expect(api.stats.studentsExportUrl('C1', 'rossi & co')).toBe(
      '/api/v2/t/acme/courses/C1/students/export?q=rossi+%26+co',
    );
  });
});
