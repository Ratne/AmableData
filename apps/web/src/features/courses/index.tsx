import { Skeleton } from '@amable/ui/ui/skeleton';
import { lazy, Suspense } from 'react';
import type { ContactCoursesPanelProps } from './components/contact-portal';

/*
 * Public surface of the courses feature for other modules. Import from
 * `features/courses` only; internals may move.
 */

export type { ContactCoursesPanelProps } from './components/contact-portal';

const LazyContactCoursesPanel = lazy(() =>
  import('./components/contact-portal').then((m) => ({ default: m.ContactCoursesPanel })),
);

/** "Corsi" tab of the contact page (lazy chunk); must render under the `/t/$tenant` route. */
export function ContactCoursesPanel(props: ContactCoursesPanelProps) {
  return (
    <Suspense fallback={<Skeleton className="h-28 w-full" />}>
      <LazyContactCoursesPanel {...props} />
    </Suspense>
  );
}
