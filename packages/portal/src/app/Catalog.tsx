import type { PortalCourseCard } from '../types';
import { lessonCount } from './format';
import { Failure, Link, ProgressLine, Skeleton, useApp, useLoad, usePageTitle } from './shared';

/** Catalogo: events (admin order) with their visible courses, then the courses without an event. */
export function Catalog() {
  const app = useApp();
  const s = app.strings;
  const [load, retry] = useLoad(() => app.api.catalog(), [app.locale]);
  usePageTitle(s.catalogTitle);

  if (load.state === 'loading') {
    return <Skeleton blocks={[{ h: 34, w: '40%' }, { h: 220 }, { h: 220 }]} />;
  }
  if (load.state === 'failed') return <Failure failure={load.failure} onRetry={retry} home />;
  const { events, courses } = load.value;
  return (
    <div>
      <h1>{s.catalogTitle}</h1>
      {app.texts.welcome === null ? null : <p class="pt-pre pt-muted">{app.texts.welcome}</p>}
      {events.map((event) => (
        <section key={event.id} class="pt-section" aria-labelledby={`ev-${event.id}`}>
          <h2 id={`ev-${event.id}`}>{event.title}</h2>
          {event.description === null ? null : <p class="pt-pre pt-muted">{event.description}</p>}
          <CourseGrid courses={event.courses} />
        </section>
      ))}
      {courses.length === 0 ? null : (
        <section class="pt-section" aria-label={events.length === 0 ? undefined : s.otherCourses}>
          {events.length === 0 ? null : <h2>{s.otherCourses}</h2>}
          <CourseGrid courses={courses} />
        </section>
      )}
    </div>
  );
}

function CourseGrid({ courses }: { courses: readonly PortalCourseCard[] }) {
  const { strings } = useApp();
  return (
    <ul class="pt-grid">
      {courses.map((course) => (
        <li key={course.id}>
          <Link to={{ name: 'course', id: course.id }} class="pt-card">
            {course.image === null ? (
              <span class="pt-cover empty" aria-hidden="true">
                {([...course.title.trim()][0] ?? '').toUpperCase()}
              </span>
            ) : (
              <img class="pt-cover" src={course.image} alt="" loading="lazy" />
            )}
            <div class="pt-card-body">
              <h3>{course.title}</h3>
              {course.description === null ? null : <p class="pt-clamp">{course.description}</p>}
              <span class="pt-meta">{lessonCount(course.lessons, strings)}</span>
              <ProgressLine percent={course.percent} />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
