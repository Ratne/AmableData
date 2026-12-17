import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulid';
import { purgeCourses, type ArchiveDeps } from '../../src/archive/scheduler';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import { FakeDos, FakeR2 } from '../backup/helpers';
import type { TestTenant } from '../crm/helpers';

const TENANT = 'tenant_acme';
const DAY = 86_400_000;

let r2: FakeR2;
let dos: FakeDos;
let t: TestTenant;
let clock: { now: number };
let deps: ArchiveDeps;

beforeEach(() => {
  r2 = new FakeR2();
  dos = new FakeDos();
  t = dos.get(TENANT).crm;
  clock = { now: t.clock.now };
  deps = {
    bucket: r2.asBucket(),
    db: {} as D1Database,
    stub: (tenantId, db) => dos.archiveStub(tenantId, db, () => clock.now),
    now: () => clock.now,
  };
});

const folder = (videoId: string) => `tenants/${TENANT}/courses/videos/${videoId}/`;

function newLesson(): string {
  const course = t.op('courses.create', { title: 'C' });
  const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
  return t.op('courses.lessons.create', { module_id: module.id, title: 'L' }).id;
}

/** A video with its source on R2, processed `jobs.length` times (the last job makes it ready). */
async function video(lessonId: string, jobs: string[], outcome: 'ready' | 'failed' = 'ready') {
  const id = ulid();
  const key = `${folder(id)}source.mp4`;
  await r2.put(key, 'source');
  t.op('courses.videos.createUpload', {
    id,
    lesson_id: lessonId,
    locale: null,
    source_key: key,
    source_filename: 'a.mp4',
    source_size: 1000,
  });
  t.op('courses.videos.uploaded', { id, source_size: 1000, source_container: 'mp4' });
  for (const [i, jobId] of jobs.entries()) {
    t.op('courses.videos.start', { id, job_id: jobId }, SYSTEM_ACTOR);
    await r2.put(`${folder(id)}hls/${jobId}/720p_00000.ts`, 'seg');
    if (i < jobs.length - 1) {
      t.op(
        'courses.videos.fail',
        { id, job_id: jobId, error: 'retry', final: false, counted: true },
        SYSTEM_ACTOR,
      );
    }
  }
  const last = jobs.at(-1)!;
  if (outcome === 'ready') {
    await r2.put(`${folder(id)}hls/${last}/master.m3u8`, '#EXTM3U');
    t.op(
      'courses.videos.complete',
      { id, job_id: last, duration_s: 1, width: 2, height: 2, renditions: [], poster_file: null },
      SYSTEM_ACTOR,
    );
  } else {
    t.op(
      'courses.videos.fail',
      { id, job_id: last, error: 'bad', final: true, counted: true },
      SYSTEM_ACTOR,
    );
  }
  return { id, key };
}

const keys = () => [...r2.objects.keys()].sort();
const videoIds = () =>
  t.db.all<{ id: string }>(`SELECT id FROM course_videos ORDER BY id`).map((r) => r.id);

describe('courses trash purge: videos', () => {
  it('empties the HLS folder of every job and the source, then the lesson can go', async () => {
    const lessonId = newLesson();
    const doomed = await video(lessonId, [ulid(), ulid()]);
    // Over one listing page: emptied 1000 keys at a time.
    for (let i = 0; i < 1100; i += 1)
      await r2.put(`${folder(doomed.id)}hls/X/${String(i).padStart(5, '0')}.ts`, 's');
    const live = await video(newLesson(), [ulid()]);
    const before = keys().filter((k) => k.startsWith(folder(live.id)));
    t.op('courses.lessons.delete', { id: lessonId });
    clock.now = t.clock.now + 31 * DAY;

    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    expect(keys().filter((k) => k.startsWith(folder(doomed.id)))).toEqual([]);
    expect(keys().filter((k) => k.startsWith(folder(live.id)))).toEqual(before);
    expect(videoIds()).toEqual([live.id]);
    expect(t.db.all(`SELECT id FROM course_lessons WHERE id = ?`, lessonId)).toEqual([]);
  });

  it('keeps a source still used by a re-processed video until that one goes too', async () => {
    const lessonId = newLesson();
    const original = await video(lessonId, [ulid()]);
    const { video: substitute } = t.op('courses.videos.retranscode', {
      id: original.id,
      new_id: ulid(),
    });
    const job = ulid();
    t.op('courses.videos.start', { id: substitute.id, job_id: job }, SYSTEM_ACTOR);
    await r2.put(`${folder(substitute.id)}hls/${job}/master.m3u8`, '#EXTM3U');
    t.op(
      'courses.videos.complete',
      {
        id: substitute.id,
        job_id: job,
        duration_s: 1,
        width: 2,
        height: 2,
        renditions: [],
        poster_file: null,
      },
      SYSTEM_ACTOR,
    );
    // The substitute is ready: the original went to the trash; 31 days later it is purged.
    clock.now = t.clock.now + 31 * DAY;
    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    expect(videoIds()).toEqual([substitute.id]);
    expect(keys()).toEqual([original.key, `${folder(substitute.id)}hls/${job}/master.m3u8`].sort());

    // Both gone at once: the shared source goes with them.
    t.clock.now = clock.now;
    t.op('courses.videos.delete', { id: substitute.id });
    clock.now = t.clock.now + 31 * DAY;
    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    expect(videoIds()).toEqual([]);
    expect(keys()).toEqual([]);
  });

  it('resumes an HLS folder cut short by the budget on the next pass', async () => {
    const lessonId = newLesson();
    const doomed = await video(lessonId, [ulid()]);
    for (let i = 0; i < 2500; i += 1)
      await r2.put(`${folder(doomed.id)}hls/Y/${String(i).padStart(5, '0')}.ts`, 's');
    t.op('courses.videos.delete', { id: doomed.id });
    clock.now = t.clock.now + 31 * DAY;
    let calls = 0;
    expect(await purgeCourses(deps, TENANT, clock.now, () => (calls += 1) > 2)).toBe(false);
    expect(videoIds()).toEqual([doomed.id]);
    const left = keys().filter((k) => k.startsWith(folder(doomed.id))).length;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(2503);
    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    expect(videoIds()).toEqual([]);
    expect(keys()).toEqual([]);
  });

  it('removes the files of earlier jobs of live videos, never the served ones nor a newer job', async () => {
    const at = clock.now;
    const old1 = ulid(at - 3 * DAY);
    const old2 = ulid(at - 2 * DAY);
    const served = ulid(at - DAY);
    const ready = await video(newLesson(), [old1, old2, served]);
    const failed = await video(newLesson(), [ulid(at - 2 * DAY), ulid(at - DAY)], 'failed');
    // A job claimed after the pass started (the failed video retried meanwhile) keeps its files.
    const newer = ulid(at + DAY);
    await r2.put(`${folder(failed.id)}hls/${newer}/720p_00000.ts`, 'seg');
    // A video being processed is left alone.
    const busy = await video(newLesson(), [ulid(at - 2 * DAY), ulid(at - DAY)], 'failed');
    t.op('courses.videos.retry', { id: busy.id });
    t.op('courses.videos.start', { id: busy.id, job_id: ulid(at) }, SYSTEM_ACTOR);
    const busyKeys = keys().filter((k) => k.startsWith(folder(busy.id)));
    expect(t.db.all(`SELECT id FROM course_videos WHERE hls_stale = 1 ORDER BY id`)).toHaveLength(
      3,
    );

    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    expect(keys().filter((k) => k.startsWith(folder(ready.id)))).toEqual([
      `${folder(ready.id)}hls/${served}/720p_00000.ts`,
      `${folder(ready.id)}hls/${served}/master.m3u8`,
      `${folder(ready.id)}source.mp4`,
    ]);
    expect(keys().filter((k) => k.startsWith(folder(failed.id)))).toEqual([
      `${folder(failed.id)}hls/${newer}/720p_00000.ts`,
      `${folder(failed.id)}source.mp4`,
    ]);
    expect(keys().filter((k) => k.startsWith(folder(busy.id)))).toEqual(busyKeys);
    const flagged = () =>
      t.db
        .all<{ id: string }>(`SELECT id FROM course_videos WHERE hls_stale = 1 ORDER BY id`)
        .map((r) => r.id);
    // The failed video kept a folder it could not judge yet: it stays flagged, not marked clean.
    expect(flagged()).toEqual([failed.id, busy.id].sort());

    // A later pass, after that job: its files go and the flag with them.
    clock.now = at + 2 * DAY;
    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    expect(keys().filter((k) => k.startsWith(folder(failed.id)))).toEqual([
      `${folder(failed.id)}source.mp4`,
    ]);
    expect(flagged()).toEqual([busy.id]);
  });
});
