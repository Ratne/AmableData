import {
  COURSE_STUDENT_SORTS,
  type CourseStudentSort,
  type CourseStudentsFilter,
} from '@amable/api-types';

/**
 * Pure helpers of the course statistics (Studenti and Report tabs, progress
 * of a contact): durations for people, the table sort as the API filter, bar
 * widths, shares of students.
 */

/** Seconds played as a short duration: `45 s`, `12 min`, `1 h 5 min`. */
export function formatWatched(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${String(total)} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

/** Column ids of the students table that the API sorts on (the others are not sortable). */
export function isStudentSort(columnId: string): columnId is CourseStudentSort {
  return (COURSE_STUDENT_SORTS as readonly string[]).includes(columnId);
}

/** The students filter of the toolbar: an empty search is no filter. */
export function studentsFilter(
  search: string,
  sort: { columnId: string; direction: 'asc' | 'desc' },
): CourseStudentsFilter {
  const q = search.trim();
  return {
    ...(q === '' ? {} : { q }),
    sort: isStudentSort(sort.columnId) ? sort.columnId : 'last_activity',
    direction: sort.direction,
  };
}

/** Width of a bar in percent of `max` (0 when there is nothing to compare with). */
export function barPercent(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value * 100) / max));
}

/** Share of the students in whole percent, rounded down (100 only when every student is counted). */
export function sharePercent(value: number, total: number): number {
  if (total <= 0 || value <= 0) return 0;
  return Math.min(100, Math.floor((value * 100) / total));
}
