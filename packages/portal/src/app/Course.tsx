import { formatDuration, lessonCount } from './format';
import { courseStart } from './progress';
import { Failure, Link, ProgressLine, Skeleton, useApp, useLoad, usePageTitle } from './shared';

/**
 * Corso: modules and their lessons in the order the student sees them (the
 * core applies `lessons_desc`), numbered across the course; the course
 * progress, a check on the completed lessons, and a button to start,
 * continue or review the course.
 */
export function Course({ id }: { id: string }) {
  const app = useApp();
  const s = app.strings;
  const [load, retry] = useLoad(() => app.api.course(id), [id, app.locale]);
  usePageTitle(load.state === 'ok' ? load.value.title : null);

  if (load.state === 'loading') {
    return <Skeleton blocks={[{ h: 18, w: '30%' }, { h: 34, w: '70%' }, { h: 60 }, { h: 240 }]} />;
  }
  if (load.state === 'failed') return <Failure failure={load.failure} onRetry={retry} />;
  const course = load.value;
  const lessons = course.modules.flatMap((module) => module.lessons);
  const start = courseStart(lessons);
  let number = 0;
  return (
    <div>
      <ol class="pt-crumbs">
        <li>
          <Link to={{ name: 'catalog' }}>{s.coursesCrumb}</Link>
        </li>
        {course.event === null ? null : <li>{course.event.title}</li>}
      </ol>
      <div class={course.image === null ? 'pt-hero' : 'pt-hero has-cover'}>
        {course.image === null ? null : <img src={course.image} alt="" />}
        <div>
          <h1>{course.title}</h1>
          {course.description === null ? null : <p class="pt-pre pt-muted">{course.description}</p>}
          <p class="pt-small pt-muted">{lessonCount(lessons.length, s)}</p>
          <p class="pt-small">
            <ProgressLine percent={course.percent} />
          </p>
          {start === null ? null : (
            <Link to={{ name: 'lesson', id: start.lessonId }} class="pt-btn primary">
              {start.action === 'start'
                ? s.startCourse
                : start.action === 'continue'
                  ? s.continueCourse
                  : s.reviewCourse}
            </Link>
          )}
        </div>
      </div>
      {course.modules.map((module) => (
        <section key={module.id} class="pt-module" aria-labelledby={`mod-${module.id}`}>
          <h2 id={`mod-${module.id}`}>{module.title}</h2>
          {module.description === null ? null : <p class="pt-pre pt-muted">{module.description}</p>}
          <ol class="pt-lessons">
            {module.lessons.map((lesson) => {
              number += 1;
              const length = lesson.video ? formatDuration(lesson.duration_s) : null;
              return (
                <li key={lesson.id}>
                  <Link to={{ name: 'lesson', id: lesson.id }}>
                    <span
                      class={
                        lesson.completed
                          ? 'pt-num done'
                          : lesson.started
                            ? 'pt-num started'
                            : 'pt-num'
                      }
                      aria-hidden="true"
                    >
                      {lesson.completed ? '✓' : number}
                    </span>
                    <span class="pt-lesson-title">
                      {lesson.title}
                      {lesson.completed || lesson.started ? (
                        <span class="pt-sr">
                          , {lesson.completed ? s.lessonCompleted : s.lessonStarted}
                        </span>
                      ) : null}
                    </span>
                    <span class="pt-lesson-meta">
                      {lesson.video
                        ? (length ?? '')
                        : lesson.video_processing
                          ? s.videoProcessingTitle
                          : s.textLesson}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
