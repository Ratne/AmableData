import { interpolate } from '@amable/i18n/locale';
import { useRef, useState } from 'preact/hooks';
import type { PortalStrings } from '../strings';
import type { PortalLessonDetail, PortalProgressState } from '../types';
import { formatBytes } from './format';
import { Player } from './Player';
import { Failure, Link, Skeleton, Spinner, useApp, useLoad, usePageTitle } from './shared';

/**
 * Lezione: video (or "being processed"), description, the content as HTML
 * (sanitized by the core), attachments, "Mark as completed", previous and
 * next lesson in the order shown. The player sends the progress and starts
 * again from the resume point.
 */
export function Lesson({ id }: { id: string }) {
  const app = useApp();
  const [load, retry] = useLoad(() => app.api.lesson(id), [id, app.locale]);
  usePageTitle(load.state === 'ok' ? load.value.title : null);

  if (load.state === 'loading') {
    return <Skeleton blocks={[{ h: 18, w: '40%' }, { h: 34, w: '70%' }, { h: 300 }, { h: 80 }]} />;
  }
  if (load.state === 'failed') return <Failure failure={load.failure} onRetry={retry} />;
  return <LessonView key={load.value.id} lesson={load.value} onRetry={retry} />;
}

/** What the page knows of the completion: the lesson, then the answers of the progress calls. */
export interface Completion {
  readonly completed: boolean;
  /** The course after the last call (unknown before one). */
  readonly course: { readonly percent: number; readonly completed: boolean } | null;
}

function LessonView({ lesson, onRetry }: { lesson: PortalLessonDetail; onRetry: () => void }) {
  const app = useApp();
  const s = app.strings;
  const id = lesson.id;
  const video = lesson.video;
  const [completion, setCompletion] = useState<Completion>({
    completed: lesson.progress.completed,
    course: null,
  });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // When the student last pressed the button: older player answers must not undo it.
  const toggledAt = useRef(0);
  const progressed = (state: PortalProgressState) =>
    setCompletion({
      completed: state.completed,
      course: { percent: state.course_percent, completed: state.course_completed },
    });
  const played = (state: PortalProgressState, sentAt: number) => {
    if (sentAt >= toggledAt.current) progressed(state);
  };
  const toggle = async () => {
    toggledAt.current = performance.now();
    setSaving(true);
    setFailed(false);
    const answer = await app.api.complete(id, !completion.completed);
    setSaving(false);
    if (answer.ok) progressed(answer.value);
    else if (answer.failure.status === 401) app.sessionLost();
    else setFailed(true);
  };
  return (
    <article>
      <ol class="pt-crumbs">
        <li>
          <Link to={{ name: 'catalog' }}>{s.coursesCrumb}</Link>
        </li>
        <li>
          <Link to={{ name: 'course', id: lesson.course.id }}>{lesson.course.title}</Link>
        </li>
        <li>{lesson.module.title}</li>
      </ol>
      <h1>{lesson.title}</h1>
      {video === null ? null : video.status === 'ready' ? (
        <Player
          key={video.id}
          lessonId={id}
          video={video}
          tracks={lesson.tracks}
          resume={lesson.progress.resume_s}
          onProgress={played}
          renew={async () => {
            const answer = await app.api.lesson(id);
            if (!answer.ok) {
              if (answer.failure.status === 401) app.sessionLost();
              return null;
            }
            const next = answer.value.video;
            return next?.status === 'ready' && next.id === video.id ? next : null;
          }}
          onRetry={onRetry}
        />
      ) : (
        <div class="pt-processing pt-player" role="status">
          <h2 style={{ margin: 0 }}>{s.videoProcessingTitle}</h2>
          <p>{s.videoProcessingText}</p>
        </div>
      )}
      {lesson.description === null ? null : (
        <div class="pt-content">
          <p class="pt-pre">{lesson.description}</p>
        </div>
      )}
      {lesson.content_html === null ? null : (
        <div class="pt-content" dangerouslySetInnerHTML={{ __html: lesson.content_html }} />
      )}
      {lesson.attachments.length === 0 ? null : (
        <section class="pt-section" aria-labelledby="pt-attachments">
          <h2 id="pt-attachments">{s.attachments}</h2>
          <ul class="pt-files">
            {lesson.attachments.map((file) => (
              <li key={file.id}>
                <a href={file.url} download={file.filename}>
                  <span class="pt-file-name">{file.filename}</span>
                  <span class="pt-file-size">
                    {formatBytes(file.size, app.locale)}
                    <span class="pt-sr">, {s.download}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <CompletionControls
        strings={s}
        completion={completion}
        saving={saving}
        onToggle={() => void toggle()}
      />
      {failed ? (
        <p class="pt-alert err" role="alert" style={{ marginTop: '10px' }}>
          {s.completeFailed}
        </p>
      ) : null}
      {lesson.prev === null && lesson.next === null ? null : (
        <nav class="pt-pager" aria-label={`${s.previousLesson} / ${s.nextLesson}`}>
          {lesson.prev === null ? null : (
            <Link to={{ name: 'lesson', id: lesson.prev.id }}>
              <small>{s.previousLesson}</small>
              {lesson.prev.title}
            </Link>
          )}
          {lesson.next === null ? null : (
            <Link to={{ name: 'lesson', id: lesson.next.id }} class="next">
              <small>{s.nextLesson}</small>
              {lesson.next.title}
            </Link>
          )}
        </nav>
      )}
    </article>
  );
}

/**
 * "Mark as completed", its undo, and the course after the last call. One
 * button in the same place for both (the keyboard focus stays on it), busy
 * with `aria-disabled` while saving (a disabled control drops the focus), and
 * a status region present from the start, so screen readers read the result.
 */
export function CompletionControls({
  strings: s,
  completion,
  saving,
  onToggle,
}: {
  strings: PortalStrings;
  completion: Completion;
  saving: boolean;
  onToggle: () => void;
}) {
  const { completed, course } = completion;
  return (
    <div class="pt-complete">
      {completed ? (
        <span class="pt-done">
          <span aria-hidden="true">✓</span> {s.lessonCompleted}
        </span>
      ) : null}
      <button
        type="button"
        class={completed ? 'pt-link' : 'pt-btn primary'}
        aria-disabled={saving}
        onClick={() => {
          if (!saving) onToggle();
        }}
      >
        {saving && !completed ? <Spinner /> : null}
        {completed ? s.markNotCompleted : s.markCompleted}
      </button>
      <span class="pt-small pt-muted" role="status">
        {course === null ? null : (
          <>
            {completed ? <span class="pt-sr">{s.lessonCompleted}. </span> : null}
            {course.completed
              ? s.courseCompleted
              : interpolate(s.courseProgress, { percent: course.percent })}
          </>
        )}
      </span>
    </div>
  );
}
