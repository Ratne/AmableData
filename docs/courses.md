# Courses

The Courses module lets a workspace publish video courses to its contacts: events group
courses, courses hold modules and lessons, lessons carry rich text, attachments and a video
(one per language). Students are CRM contacts; what each of them sees is decided by CRM tags, so access can
be granted and revoked by hand, by forms, checkouts or automations.

This page describes how the module works and the rules every change has to keep. The binding
technical spec of the milestones is `plan/spec.md`.

## Contents

1. [Where the code lives](#where-the-code-lives)
2. [Content structure](#content-structure)
3. [Access with tags](#access-with-tags)
4. [Attachments](#attachments)
5. [Trash and purge](#trash-and-purge)
6. [API, permissions and MCP](#api-permissions-and-mcp)
7. [Student portal and custom domain](#student-portal-and-custom-domain)
8. [Video upload and processing](#video-upload-and-processing)
9. [Uploads for agents: URL import, upload links, inline files](#uploads-for-agents-url-import-upload-links-inline-files)
10. [Progress, events and automation triggers](#progress-events-and-automation-triggers)
11. [Known limits](#known-limits)

## Where the code lives

| Piece                                                              | Where                                                                               |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Tables (TenantDb)                                                  | `packages/db/src/migrations/tenant/0040_courses.ts`, `0041_courses_published_at.ts` |
| Parent indexes, lesson videos (TenantDb)                           | `…/tenant/0042_courses_parent_indexes.ts`, `0043_course_videos.ts`                  |
| Processing queue (installation D1)                                 | `packages/db/src/migrations/installation/0024_video_jobs.ts`                        |
| Contracts (zod + types)                                            | `packages/api-types/src/courses/index.ts`                                           |
| Access rules (pure evaluator)                                      | `apps/core/src/courses/access.ts`                                                   |
| Content ops (CRUD, order, publish, trash, duplicate, translations) | `apps/core/src/courses/content.ts`, `model.ts`                                      |
| Visibility for one contact, preview as a contact                   | `apps/core/src/courses/visibility.ts`                                               |
| Lesson files (rows) and their REST routes (R2)                     | `apps/core/src/courses/files.ts`, `files-api.ts`                                    |
| Lesson videos (rows), REST routes, HLS helpers                     | `apps/core/src/courses/videos.ts`, `videos-api.ts`, `hls.ts`                        |
| Video processing: queue, Durable Object + container, gateway       | `apps/core/src/courses/transcode/`                                                  |
| URL imports (Durable Object `CourseImporter`), upload links        | `…/courses/imports.ts`, `importer.ts`, `upload-links.ts`, `ingest-api.ts`           |
| REST v2 routes                                                     | `apps/core/src/courses/api.ts` (OpenAPI document "publishing")                      |
| Trash list (admin, newest first)                                   | `apps/core/src/courses/trash.ts`                                                    |
| Trash purge                                                        | `apps/core/src/courses/purge.ts`, called by `apps/core/src/archive/scheduler.ts`    |
| MCP tools and reference                                            | `apps/core/src/mcp/tools/courses.ts`, `apps/core/src/mcp/reference/courses.ts`      |
| Student portal identity (TenantDb `0044_portal.ts`, ops, sign-in)  | `apps/core/src/courses/portal/` (`identity.ts`, `auth.ts`, `api.ts`)                |
| Student portal contents and gateway ops                            | `apps/core/src/courses/portal/` (`content.ts`, `render.ts`, `gateway.ts`)           |
| Student portal on the edge (host, API relay, video, page)          | `apps/edge/src/public/dedicated.ts`, `hosts.ts`, `apps/edge/src/portal/`            |
| Student progress (TenantDb `0045_course_progress.ts`), counters    | `apps/core/src/courses/portal/progress.ts`, `apps/core/src/courses/progress.ts`     |
| Report figures, batched rebuilds (TenantDb `0046_course_stats.ts`) | `apps/core/src/courses/progress.ts`, alarm in `apps/core/src/do/tenant-db.ts`       |
| Course events (outbox)                                             | `packages/core/src/courses-events.ts`                                               |
| Portal contract, app bundle, signed video URLs                     | `packages/portal` (`src/`, `generated/bundle.ts`)                                   |
| Admin pages (courses, "Portale" tab, "Corsi" tab of a contact)     | `apps/web/src/features/courses/` (`portal-settings.tsx`, `contact-portal.tsx`)      |

Every operation on the data is a synchronous op of the TenantDb Durable Object (one
transaction per call, merged into `crmOps`); storage (R2), email and network calls stay in the
worker around them.

## Content structure

```
Event (optional) ─▶ Course ─▶ Module ─▶ Lesson ─▶ Files (attachments, chapter and subtitle tracks)
```

- **Events** are plain containers that group courses in the catalog (no dates). A course can
  also stand outside any event (`event_id` null).
- **Courses** carry the language of their base texts (`locale`, the workspace language by
  default), a cover image from the media library and a `draft` / `published` status.
- **Modules** group lessons. `lessons_desc` shows the lessons to students newest first; the
  admin order does not change.
- **Lessons** have a plain text description (max 5,000 characters), rich text content (a
  Tiptap document, max 256 KB, sanitized on save) and a `draft` / `published` status.
- Every level is ordered by `position`. A reorder call (`PUT …/order`) must list every live
  child of the parent exactly once, otherwise it is refused with a 422.
- A lesson can move to another module of the same course only (`cross_course_move`).
- **Translations** override the title, description and content of any level in one language
  (`en`, `it`, `es`); missing fields fall back to the base text. An empty description or an
  empty document (only empty paragraphs) is no override.
- **Duplicate** copies a course with its modules, lessons, texts, translations and access
  rules, always in draft. Attachments and videos are not copied.

A student sees a lesson only when **all** of these hold:

1. the lesson is published and its course is published;
2. no level above it (event, course, module) and the lesson itself is in the trash;
3. the access rules grant it (next section).

A module or a course with no visible lesson is hidden, and so is an event with no visible
course. Publishing a course makes its already published lessons visible at once.

## Access with tags

Each event, course, module and lesson has access rules on CRM tags:

```json
{ "match": "any", "include": ["tag_id", "…"], "exclude": ["tag_id", "…"] }
```

At most 50 include and 50 exclude tags per level. Writing `access` replaces all the rules of
that level (`[]` clears a list); a tag cannot be both included and excluded, and unknown or
deleted tags are refused (422). The rules are evaluated along the chain of a lesson,
`[event?, course, module, lesson]`, by one pure function (`apps/core/src/courses/access.ts`):

1. **Exclusions win.** If any level of the chain excludes a tag the contact has, the lesson is
   denied, whatever else grants it. An exclusion on a course therefore closes every module and
   lesson below it.
2. **Open content.** If no level of the chain has an include rule, the lesson is open to every
   contact who can sign in to the portal.
3. **Grant at any level.** Otherwise the lesson is granted when at least one restricted level
   is satisfied: a tag on the course opens the whole course, a tag on one lesson opens only that
   lesson (useful for a free preview lesson inside a paid course).
4. **Match mode.** With `any` the contact needs one of the level's include tags; with `all`
   the contact needs every one of them.

**Fail-closed rule for deleted tags.** A level with include rules stays restricted even when
its tags are deleted:

- with `any`, only live tags count, and when none is left the level grants nobody;
- with `all`, a deleted include tag makes the level impossible to satisfy;
- exclusions on deleted tags are ignored.

Deleting a tag can therefore close content, but it never opens it. The admin API returns each
tag with a `deleted` flag so the UI can flag the affected rules.

**Granting with automations.** Because access follows tags, the existing automation steps are
the way to manage it: `apply_tag` after a purchase, a form or a booking grants a course;
`remove_tag` revokes it. There is no native expiry: for access that ends after a period, put a
`delay` step (for example 365 days) before `remove_tag`. Access is evaluated on every request,
so a removed tag closes the content at the student's next request.

**Preview as a contact.** `POST /courses/{id}/preview-as {contact_id}` (needs `courses:read`
and `contacts:read`) returns the catalog and, for one course, every lesson with its access
outcome (`open`, `granted`, `excluded`, `not_granted`) and visibility. It is read only (no
session, no signed URL, no progress) and audited as `courses.preview_as`.

## Attachments

A lesson file has a **role**:

| Role         | What it is                          | Rules                |
| ------------ | ----------------------------------- | -------------------- |
| `attachment` | A file the student downloads        | Any type, max 500 MB |
| `chapter`    | Chapter markers of the lesson video | WebVTT, max 2 MB     |
| `subtitle`   | Subtitles of the lesson video       | WebVTT, max 2 MB     |

- **Upload** follows the media library protocol, under `/courseLessons/{id}/files/uploads`:
  1. `POST …/uploads` with `{filename, size}` returns `{upload, upload_id, part_size}`;
  2. each part (10 MiB, the last one smaller) goes as raw bytes to
     `PUT …/uploads/{upload}/parts/{n}?upload_id=`;
  3. `POST …/uploads/{upload}/complete` with `{upload_id, parts, filename, role, locale?}`
     joins them and adds the file to the lesson.

  `DELETE …/uploads/{upload}?upload_id=` cancels. A completion retried after a lost response
  returns the same file.

- **Type detection.** The content type is decided by the server from the bytes and a closed
  list of extensions, never from the client. HTML, SVG, scripts and unknown types are stored
  as `application/octet-stream`.
- **Tracks** must be WebVTT: UTF-8 text starting with `WEBVTT` (an optional BOM before it).
  A refused upload is removed from storage. A lesson holds one live track per role and
  `locale` (null = the course language): uploading a new one moves the previous one to the
  trash in the same transaction. `PATCH` never replaces: a taken slot is a 409.
- **Edit** with `PATCH /courseLessonFiles/{id}` (file name, role, locale, position). Moving a
  file between `attachment` and a track role checks its bytes again.
- **Storage.** Files live on R2 under `tenants/<tenant>/courses/files/<id>.<ext>`, private:
  never under the public `/m/` media path.
- **Download.** `GET /courseLessonFiles/{id}/content` (admin, `courses:read`) answers with
  `nosniff` and shows in the browser only types that cannot carry script (images, PDF, audio,
  video, plain text); everything else, HTML and SVG included, is downloaded, under a CSP that
  runs no script. Students will download through the portal (see below), only for lessons
  they can see.
- **Large files and resumed downloads.** Both downloads, the admin one and the portal one
  (`GET /portal/api/files/{id}`, the edge passes `Range` and `If-Range` to the core and the
  answer back), stream from R2 without holding the file in memory, with `Content-Length`,
  `Accept-Ranges: bytes` and the R2 `ETag`. One range (`bytes=first-last`, `first-`,
  `-suffix`) answers 206 with `Content-Range`; a range past the end 416 with
  `Content-Range: bytes */size`; several ranges or a malformed header get the whole file (200),
  and so does an `If-Range` that is not the current `ETag` (a date never matches: no
  `Last-Modified` is sent). The file name stays on every part (`filename*` RFC 5987 for
  non-ASCII names). Checked on the local stack with a 300 MB attachment: whole downloads and
  `curl -C -` resumes give the same SHA-256, the worker memory does not move
  (`plan/e2e/m8_large.py`).

## Trash and purge

- Deleting a level moves it and everything below it to the trash with **one** timestamp;
  restoring brings back exactly what was deleted together with it (content deleted earlier on
  its own stays in the trash). A child cannot be restored while its parent is in the trash
  (409, restore the parent first). A restored item takes its old place among its siblings, or
  goes last when a live sibling holds that position now (for example after a reorder).
- Items stay restorable for **30 days**. After that a restore answers 404: the item belongs to
  the purge.
- `GET /courseTrash` (`courses:read`) lists the trash newest first, page by page: without
  `course_id` the events and courses, with it the modules and lessons of that course. A course
  deleted together with its event (a lesson with its module) is not listed on its own: it comes
  back with it and is counted in `with_children`; `parent.deleted` marks one that waits for its
  event or module. The Cestino tab of Courses and the Cestino of a course page read it.
- The purge runs in the daily retention pass of each tenant (`archive/scheduler.ts`, 5-minute
  cron, wall-clock budget). It removes items leaves first (files, videos, lessons, modules,
  courses, events) so the foreign keys always hold, and only once nothing references an item
  any more. For each batch the R2 objects are deleted first (at most 1,000 keys per call; for a
  video its whole HLS folder, listed page by page, and its original unless a video not yet due
  still uses it), then the rows, with their access rules and translations (with a lesson its
  student progress, with a course its enrollments and report figures). Student rows go first and
  at most 5,000 per call: a lesson or course with more students stays in the trash until the
  next calls of the same pass have deleted them, then goes. A storage failure
  or the end of the budget leaves the rest of the batch for the next pass. The same pass removes
  the files that failed or interrupted jobs left next to the ones a video uses; files of a job
  started after the pass began are left for a later pass (the video stays marked until then).

## API, permissions and MCP

| Permission        | Allows                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| `courses:read`    | Read events, courses, modules, lessons, files, videos and translations; download files, preview videos           |
| `courses:write`   | Create, edit, order, duplicate, delete and restore content; upload and edit files and videos, process them again |
| `courses:publish` | Publish and unpublish courses and lessons                                                                        |

**Lists.** The list routes (`GET /courseEvents`, `/courses`, `/courseLessons/{id}/files`,
`/courseTrash`, `/courses/{id}/students`) page with `limit` (up to 200) and `next_cursor`, and with
`include_total=true` they also count every match of the same filters (`total`, null otherwise).
The admin lists (Corsi, Studenti, the Allegati of a lesson, the Cestino of Courses and of a course)
show numbered pages of 50 like the CRM lists: "1–50 di 120" with the previous and next page; a new
search or sort starts again from the first page, and a page emptied by deletes goes back one page.
The Eventi tab and the order of the courses of an event stay whole lists (dragging needs every item;
at most 500).

Preview as a contact, the students of a course and the progress of a contact also need
`contacts:read`; the CSV export of the students needs `contacts:export` or `reports:export` on top
(see [Statistics](#statistics)). Every write is in the audit log (`courses.*`), and so is the
export. All routes are in the "publishing" OpenAPI document under `/api/v2/t/{slug}`.

MCP agents get 21 curated tools (`apps/core/src/mcp/tools/courses.ts`, listed in
[docs/mcp.md](mcp.md#named-tools)) for the common work. An owner key lists 128 tools in all, the
most some MCP clients accept in one request (`budget.test.ts` checks it), so a new named tool
needs another one to go:

- events: list and create;
- courses, modules and lessons: create, update (texts, content, access rules), publish, the
  list of courses, the outline, `preview_course_as_contact`; `create_course_lesson` and
  `update_course_lesson` also take `content_text`, plain text turned into the Tiptap document
  (blank lines split paragraphs, single newlines are line breaks, URLs become links:
  `textToDoc`, the conversion of the plain-text messages);
- media: `add_lesson_file` (inline, `body_base64`), `import_lesson_file` and
  `import_lesson_video` (from a URL), `start_lesson_video_upload` (signed links and a curl
  script), `get_lesson_video`;
- progress: `list_course_students` and `get_contact_courses` (both also need `contacts:read`,
  like `preview_course_as_contact`).

Event updates, unpublishing, translations (content as Tiptap JSON), the file list, the status of
a file import, the upload links for files, the per-lesson report (only `courses:read`), delete,
restore, reorder, duplicate, file edits and downloads, video retry and retranscode, the CSV
export and the portal (status, settings, contact account, revoke sessions, reset identity)
go through `call_operation`: the `amable://reference/courses` resource lists their operation ids
next to the structure, the access rules, the lesson content nodes, the upload protocols, the
progress and step-by-step workflows (build a course, add a video from a URL or a local file,
check the processing, set access with tags and automations, publish, check what a contact sees,
translate, read the progress). Publishing, deleting, restoring and editing what students see are in the
`publish` risk class (URL imports also need outbound, so an agent key without it does not even
list them); drafts, ordering and upload parts are plain writes; the statistics are reads; the
portal settings are `admin` and resetting a portal identity is `irreversible`.

## Student portal and custom domain

**Domain.** The portal lives on its own hostname: Settings → Domains → "Course portal"
(`kind: 'portal'`), one per workspace (a second one answers 409 `portal_exists`). It shares its
hostname only with email sending. It is attached as a Workers custom domain of the edge (or a CNAME
in manual mode) and verified through `/health`. The magic links point to this hostname as stored in
the database. Removing it ends every student session and pending link (accounts and passwords
stay). When the portal setting Turnstile is on, add the hostname to the Turnstile widget (the free
plan allows 10 hostnames). In local dev the edge also mirrors each portal under
`<edge>/_portal/<slug>/` (only with `ENVIRONMENT=dev`); magic links of a workspace without a portal
domain point there.

**Host isolation.** The edge looks every hostname up once per request (cached 60 seconds per
isolate, with a copy in the public cache): on a portal hostname only the portal answers, on every
method: `/health`, `/portal/api/*`, `/portal/assets/*` (app bundle, logo), `/v/*` (video),
`/m/<own slug>/<file>` (course covers) and the app pages (`/`, `/accesso`, `/profilo`,
`/corsi/<id>`, `/lezioni/<id>`); everything else is a 404. A host lookup that fails (core
unreachable and no copy of the answer) is a 503 for every route that serves pages or belongs to
one: the portal (pages, API, assets, video), landing pages and `/p`, `/m` media, sitemaps, forms,
booking, signing, checkout, and any path not listed below. The portal origin holds the students'
session cookie, so no page of another module may ever run there. The routes that serve no page go
on as before: tracking (`/e`, `/e/server`, the neutral paths of a site for events and scripts, the
site mode only with `?site=`), tracker scripts and widget bundles (`/s.js`, `/forms.js`,
`/booking.js`, `/checkout.js`, `/sign.js`), email clicks `/r/…` and the open pixel `/o/…`, the
one-click unsubscribe `POST /unsub/…` (RFC 8058; the preferences page is a page), funnel links
`/go/…`, `/a/…` and postbacks `/pb`, the tracking domain probe `/.well-known/amable-tracking` and
the Stripe webhook. The host answer of a page is made together with the page when it is published,
so landing pages stay online while the core is down. A hostname becomes a portal host
once its domain is verified (switched off, it shows a "not available" page and nothing else);
since each edge isolate keeps the answer for up to 60 seconds, a hostname that was visited while
its domain was still pending can take up to a minute after the verification to show the portal. The
installation's own hostnames (edge and app) cannot be connected as a portal or any other web
function.

**Page.** `index.html` is made by the edge with the config inline (name, colour, logo, languages,
the Turnstile site key only when the setting is on), `cache-control: no-store`,
`x-robots-tag: noindex`, `x-frame-options: DENY` and a CSP with a nonce per request. The app
(preact, `packages/portal`) is served from memory at `/portal/assets/app.js` with a hash ETag.

**Student app.** Pages: sign-in (`/accesso`: email link by default, "sign in with password" when
the portal allows it, Turnstile only when the setting is on), catalog (`/`: events in admin order
with their courses, then the courses without an event), course (`/corsi/<id>`: modules and lessons
in the order shown, with the video length), lesson (`/lezioni/<id>`: player, chapters, description,
content, attachments, previous and next) and profile (`/profilo`: language, password, sign out).
Every answer about an address is neutral: "if this address has access, we sent you a link", and
"wrong email or password" whatever the reason. The magic link token leaves the address bar before
any other code runs, also when the link is pasted into a tab where the portal is already open. It
stays in memory and is used only when the student presses "Continue" (or Enter) on the page the
link opens, never on page load, so a mail scanner that opens links and runs their scripts does not
spend it. When the browser already has a session, the page says which account it is ("this
device is already signed in as …"): "Continue" switches to the account of the link (the old session
ends), the second button keeps the current account and leaves the link unused. A network error or
a limit on "Continue" keeps the link for another try; a used or expired link says so. A
call answered 401 brings the student back to the sign-in page ("your session has ended"); a student
who lost every course sees "you do not have access to this content" with a sign-out button. The
interface follows the student's language (it, en, es) and the workspace colour (button text and
links switch to dark when the colour is too light to read on white). The player is hls.js (light
build, inside the bundle, no worker) with an "Auto" quality menu plus every rendition; subtitles
and chapters are the lesson's WebVTT files. The bundle is about 445 KB (145 KB gzipped), most of
it the player, built for Safari 15 and later (ES2019 syntax, no script API or layout CSS the
iPhones of iOS 15 and 16 lack, a test checks it); `pnpm --filter @amable/portal build` regenerates it and a test fails when the
committed copy is stale.

**API.** `/portal/api/*` (`auth/link`, `auth/consume`, `auth/password`, `auth/logout`, `me`,
`me/password`, `catalog`, `courses/{id}`, `lessons/{id}`, `files/{id}`): each call goes to one core
op that checks the session. Every request that changes something needs `Origin` of the portal host
and the header `x-portal-csrf: 1` (403 `csrf_rejected` otherwise). The session token never appears
in a JSON body: the core hands it to the edge in an internal header and the edge sets the cookie.
Lesson content is HTML made from the editor document and passed through the HTML sanitizer of the
rich texts. Texts follow the student's language (account choice, contact language, browser, portal
default) with the base text where a translation is missing. A course or lesson the student does not
see is a 404, like one that does not exist.

**Video.** Students never get the uploaded file. The lesson answer carries
`/v/<videoId>/master.m3u8?p=<job>&e=<expiry>&s=<signature>`: HMAC of the tenant (from the host,
never from the URL), the video, the processing job, the expiry (2 hours) and the session token.
The edge checks it alone (no call to the core) against the session cookie, reads the files from R2
under the job's folder only, and adds the same query to every file name of the playlists (a
playlist with any other URI is a 502). Segments answer `Range`. A URL copied to another browser does
not play. Signing out or losing access stops new lessons at once, but URLs already handed out keep
working until they expire (2 hours at most). The player renews them itself: a request made less than
a minute before the expiry first asks the lesson again and goes out with the new signature, so long
lessons and long pauses keep playing.

Browsers: hls.js fetches with the page's cookies (same origin), so Chromium and Firefox send
`__Host-psid` on every playlist and segment. Safari on iOS 17.1 and later and on macOS uses
hls.js too (Managed Media Source). Older iPhones (no Media Source nor Managed Media Source, native
HLS) play through the browser's own player, which may not send the cookie: for them the app asks
`GET /portal/api/lessons/{id}?hls=native` and gets URLs with `n=1` signed without the session
(tenant, video, job and expiry only), valid 1 hour at most. The edge checks both kinds; the cookie
URLs stay the default everywhere else. Such a URL plays on that portal without the cookie until it
expires, also if copied. When the native player stops with an error once its URLs ran out, the
app asks the lesson again and goes on from the same point (at most once a minute).

**Who can sign in.** A live contact, not merged, that sees at least one lesson (published course,
published lesson, access granted by the tags). Settings live in `GET`/`PUT /portal/settings`: the
portal starts **off**, password sign-in on, Turnstile off.

**Sign-in methods.** The email link always works. A password is optional: with the setting "password
sign-in" on, a student can choose one in the profile and use it instead of the link; with the setting
off the sign-in page offers only the link and the core refuses password sign-in and password changes
(`password_login_disabled`; a password already set stays stored).

**Admin pages.** Courses → "Portale" tab (`?tab=portal`, `courses:read` to see it, `courses:write`
to change it): portal on or off, name, welcome text (sign-in page and top of the catalog), default
language, main colour, workspace logo,
password sign-in, Turnstile, completion threshold (50 to 100%). Name and welcome text have a
language switcher like the translations of the contents: "Testo base" (in the default language of
the portal, else the workspace one) and the other languages, where an empty field shows the base
text (placeholder) and a dot marks a language with texts of its own. They are saved in
`translations` (`{title, welcome}` per language, checked like the base texts) and the portal
shows them in the student's language, each text falling back to the base one and the name to the
workspace name: the page served by the edge uses the language of the page (browser, portal
default, workspace) for `<title>`, the app switches them when the student changes language, and
the sign-in link and password emails use the name in the student's language.
One "Save" sends every setting (the `PUT` replaces them all: without `translations` there are
none); leaving with unsaved changes asks first. Next to the form: the portal domain
with its state (pending, verified, failed), a link to Settings → Domains for members with
`domains:manage`, "Open the portal" once the domain is verified (in local dev the edge mirror), and a
go-live checklist: portal on, domain verified, a published course with a published lesson (checked
automatically) and contacts with the right tags (a reminder: "Preview as a contact" in the course menu
tells who sees what). It reads `GET /portal/status` (`courses:read`), which also says whether the
installation has Turnstile keys. Contact page → "Corsi" tab (`courses:read`): sign-in address, linked
since, password set or not, last access, language, whether the contact can sign in, the sessions
(network details only with `contacts:read_sensitive`), the warnings when no link can reach the
contact (ambiguous email, no primary email, primary email already signing in to another contact's
account: `ambiguous_email` and `link_blocked` of `GET /contacts/{id}/portal`), and "Chiudi tutte
le sessioni" / "Scollega account" with a confirmation dialog (`contacts:write`). Course progress joins
this tab with the progress milestone.

**Turnstile.** The installation keys (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`) are shared by the
admin sign-in and every portal. A workspace turns the check on with the portal setting; before that,
whoever runs the installation adds the portal hostname to the Turnstile widget in Cloudflare (the free
plan allows 10 hostnames per widget), otherwise the check fails on that hostname and students cannot
sign in. With the setting on, the check runs on every link request and on password sign-in after 3
failures; off (or without installation keys) only the request limits below protect sign-in.

**Sign-in address.** Each student has a portal account (`portal_accounts`) with one address; both
the magic link and the password resolve only through it. The first link for an address without an
account goes to the one live contact whose **primary** email it is: no link when two contacts share
it (the contact's portal view shows `ambiguous_email` until the duplicate is merged or fixed), when
that contact already has an account with another address, or when it cannot sign in. The account is
created when the link is used. The account of a deleted contact (kept for a restore) does not hold
its address any more: a new contact with the same primary email can bind it, and that binding
deletes the old account and its password. Later changes of the email in the CRM do not move the account:
`POST /contacts/{id}/portal/reset-identity` unlinks it (sessions end, pending links and the password
are deleted) and the next link binds the current primary email.

**Forms, bookings, checkouts and the site tracker.** When a submission, or an `identify` of the site
tracker, finds the contact by phone (or by a visitor already linked to it) and not by email, the
email is added as a secondary address, after the primary one, whatever the update policy of the
form. On a contact without any primary address it stays secondary: no later rewrite of the address
list promotes it (an address added by the admin, a new label, a removed address, an import, a
merge); a new address becomes primary instead, or none. Only an explicit choice makes it primary:
the star next to the address in the contact's Emails field, or `is_primary: true` in the API. A link
request for such an address sends nothing and is audited as `not_primary`, and the contact's
"Corsi" tab says that the contact has no primary email. Someone who knows a student's phone number
cannot take over the sign-in that way. On a contact that does have a primary address, an address
added by a phone match is an ordinary secondary one. When the admin removes the primary address in
the Emails field and other addresses remain, a dialog asks which one becomes primary, or none
(cancel keeps the address); the editor always saves `is_primary` on every address, so the core never
promotes one on its own. An API client that sends the list without `is_primary` keeps the old
behaviour: once the primary address is removed, the next address becomes primary.

**Magic links.** 32 random bytes, only the SHA-256 is stored, single use, 15 minutes. The request
always answers `{ok: true}` at once; the lookup, the token and the email run after the answer. The
email has the transactional purpose `portal`: it goes only to the account address, its links are
not rewritten for click tracking, it has no open pixel and no link is stored, and it is dropped if
it would leave after the link expired. Only that exact address can stop it: it is skipped when the
address is in the suppression list for a hard bounce, a complaint or a manual entry, while the
contact's marketing status (a bounce of another address, an unsubscribe) and marketing
unsubscribes of the address are ignored. The list keeps the stronger reason for an address
(bounce or complaint, then manual, then unsubscribe), so an address that left marketing and later
hard-bounces or complains is skipped too; removing that entry from the list also removes the
marketing opt-out it replaced. The student gets the same answer either way; the skipped
email is in the contact's email log. The link host is the verified portal domain from the
database, never a request header.

**Password (optional).** Argon2id with the installation pepper, 12 to 256 characters, refused when
it appears in a known breach. Changing it needs the current one, except in the first 15 minutes of a
session opened by a magic link. At most 5 set or change attempts an hour per student reach the
breach check, with or without the current password (then 429). After a change the session gets a new token, every other session
ends and the student gets an email. Wrong address, contact without access and wrong password give
the same answer after the same hashing work.

**Sessions.** Opaque random token in the `__Host-psid` cookie, only its SHA-256 in the database;
7 days without use, 30 days at most. Every portal call checks the session in the TenantDb (no cache
on the edge). Deleting the contact ends its sessions and drops its pending links (restoring it does
not bring them back);
`POST /contacts/{id}/portal/revoke-sessions` signs the student out everywhere.

**Limits** (per workspace, addresses hashed): links 5 an hour per address (above it nothing is
sent) and 20 an hour per IP; password 10 attempts per address in 15 minutes from any IP and 60
sign-ins per IP; password set or change 5 an hour per student; with the Turnstile setting on, Turnstile on every link request and on password
sign-in after 3 failures; lesson progress 120 calls a minute per contact; reads (`me`, catalog,
course, lesson, file) 120 a minute per session, then a neutral 429 with `retry-after`. The read
limit uses the Workers Rate Limiting binding `RL_PORTAL` of the core (`ratelimits` in the three
wrangler configs, namespace `1003`, 120 per 60 seconds) and the D1 counters when the binding is
missing (one D1 write per read). The video files under `/v/` never reach the core and have no such
limit.

**Admin and privacy.** `GET /contacts/{id}/portal` (`courses:read` and `contacts:read`) shows the
account and the last 50 sessions; IP, country and the full browser string only with
`contacts:read_sensitive` (the browser and system names stay visible).
Revoke and reset need `contacts:write`. Audit: `portal.settings_updated`, `portal.link_requested`,
`portal.login`, `portal.logout`, `portal.password_set`, `portal.sessions_revoked`,
`portal.identity_changed`. Entries about a student show its address as the target (the requested
one for `link_requested`, else the sign-in address of the account, else the primary email) and the
contact id in `details.contact_id`; actions of the student have the `system` actor. Erasing a
contact does not rewrite earlier audit entries: its address stays in them until the audit retention
(365 days) removes them. Erasing a contact deletes its portal rows; merging moves the account and
password to the target only when it has none, and ends the sessions of the merged contacts; the data
request of a contact includes its portal account and sessions. Ended sessions are deleted 30 days
after they end, expired links after a day, in the daily retention pass. Workspace backups never
contain the portal passwords, pending links and sessions (like the credentials of the workspace
members; accounts and progress are in them). Restoring a backup empties those three tables and
never writes them back from a file: every student signs in again with a new link and sets the
password again, so no session, link or password issued after the backup (one an attacker set, or
one the admin revoked) survives the restore.

**Security model in short.**

- The portal has its own hostname and nothing else runs there: no page of another module can read
  or use the student cookie, and a failed host lookup is a 503 for every route that serves pages;
  only the routes that never serve one (tracking, email clicks and pixel, webhooks…) go on.
- Identity is the portal account, bound once to one primary email of one contact; CRM edits and form
  submissions cannot move it (only "Scollega account" does). Ambiguous addresses get no link. An
  address that arrived through a phone match (forms, bookings, checkouts, site tracker) is never
  primary on a contact without one unless an admin marks it so.
- Tokens and sessions are random, only their SHA-256 is stored; links are single use, last 15
  minutes and are used only by a click on "Continue"; sessions slide for 7 days and end after 30. Every portal call checks the session and the
  access in the TenantDb, so revoking sessions, removing a tag, unpublishing or deleting the contact
  takes effect at the next call.
- Changes need the portal `Origin` and `x-portal-csrf: 1`; answers about an address are the same
  whatever the address; limits per address and per IP, optional Turnstile.
- Video URLs are signed for the session and the processing job and last 2 hours: a URL handed out
  before a revoke keeps working until it expires, at most 2 hours, and never in another browser.
  Students never get the uploaded file.
- Old iPhones (before iOS 17.1) play through the native player with URLs not bound to the
  session (asked only by that player, 1 hour at most, still bound to the portal, the video and the
  job): a copied URL of that kind plays until it expires (see Video above).

## Video upload and processing

Students never get the uploaded file: every lesson video is converted to HLS (adaptive
streaming) first, and the lesson shows "video being processed" until it is ready. The
[Videos module](videos.md) uses the same uploads, imports and processing queue.

**From the admin.** Open the lesson, section Video: one slot for the course language and one per
other language. "Upload video" sends the file in parts with a progress bar (an interrupted upload
can be resumed from the same browser), then the slot shows the processing progress and, once
ready, the player with a quality menu, the renditions and the processing time. A failed video
shows the error and "Retry"; the menu of a ready video offers "Process again" and "Delete".
Best source: MP4 (H.264 or HEVC) or MOV straight from the phone or the editor, up to 4K and
6 hours; portrait videos stay portrait.

**Upload (API).** Same protocol as the attachments, with its own limits (10 GiB, parts of
10 MiB, at most 1,024 parts):

1. `POST /courseLessons/{id}/video/uploads` with `{filename, size, locale?}` returns
   `{video_id, upload_id, part_size, replaced_id}`. `size` is required: above 10 GiB the upload
   is refused at once (413);
2. each part goes as raw bytes to `PUT /courseVideos/{id}/uploads/parts/{n}?upload_id=`;
3. `POST /courseVideos/{id}/uploads/complete` with `{upload_id, parts}` joins them. The
   container is detected from the bytes (MP4, MOV, WebM, Matroska); anything else is refused
   (415) and removed. The video then waits for a processing slot (`queued`).

`DELETE /courseVideos/{id}/uploads?upload_id=` cancels. A completion sent again after a lost
response returns the video as it is.

**One video per language.** A lesson holds, per language (`locale`, null = the course
language), one `ready` video (what students see) and at most one other video: the one being
uploaded, waiting or processed. A new upload on the same language sends that pending video to
the trash (its processing stops); the ready one stays visible until the new one is ready, then
goes to the trash in the same step. Statuses: `uploading`, `queued`, `processing`, `ready`,
`failed`.

**Processing.** A Cloudflare Container with ffmpeg makes up to three renditions on the short
side of the picture, never above the source: 1080p (about 5 Mbps), 720p (2.8 Mbps), 480p
(1.4 Mbps), AAC audio, 6-second segments, plus a poster image. Renditions play at most 60
frames per second: faster sources (up to the 120 fps limit) are reduced to 60, slower ones keep
their own timing. Each rendition gets the lowest H.264 level that fits its size, frame rate and
bitrate (for example 4.0 for 1080p at 30 fps, 4.2 at 60 fps, 5.1 for a 1080x2338 phone screen
at 60 fps), and interlaced sources (camcorder 1080i) are deinterlaced, poster included (container
image 1.1.0). The container has no internet
access: it reads the source and stores every file through a gateway bound to its job
(`apps/core/src/courses/transcode/`), which refuses anything once the job is no longer the
current one (409), files without a length, file names outside the HLS pattern, segments over
64 MiB, playlists over 1 MiB, posters over 5 MiB, and jobs storing more bytes than allowed or
20,000 files (the video then fails). The byte limit of a job is 3 times the source, or the
ladder bitrates for the duration of the video (all three renditions with their audio, 1.5 times:
about 6.5 GB per hour) when that is more, so compact sources such as slides with voice or screen
recordings at a few hundred kbps are accepted. The original is kept, so a video can be
processed again without asking for the file.

- At most `VIDEO_TRANSCODE_CONCURRENCY` videos (default 2) are processed at the same time
  for the whole installation; the others wait in line (`video_jobs` on the installation D1).
  A workspace with fewer videos in processing goes first, so one workspace uploading many
  videos does not hold every slot while the others wait.
- Refused for good (the video is `failed` at the first attempt, with ffmpeg's message): files
  ffmpeg cannot read (for example a damaged MP4: "moov atom not found"), pictures larger than 4K
  (long side over 4,096 px) or with a short side under 100 px, videos over 6 hours or over
  120 frames per second. Files without a duration in their header (WebM recorded in the browser,
  for example by screen or webcam recorders) are read once more to measure duration and frame
  rate before this check.
- A container that stops before the end (crash, out of memory, killed) is retried at once; a job
  that sends no news for 10 minutes is retried; after 3 attempts the video is `failed` with the
  last error. `POST /courseVideos/{id}/retry` starts over with 3 new attempts; it also puts back
  in line a video left waiting or processing without a job (an earlier step failed half way).
  A job stopped by an update of the container is retried without counting; one the processing
  stops on purpose (failed start, 6-hour cap) counts. A job is stopped after 6 hours and the video
  fails. A temporary storage
  error while the container saves a file is retried by the container. When the workspace cannot
  be reached at the moment a video fails for good, the job stays in the queue as `failing`
  (without a slot) and the 5-minute cron records the failure.
- `POST /courseVideos/{id}/retranscode` processes a ready video again from its original: a new
  video that replaces it once ready.
- `GET /courseVideos/{id}` returns status, progress, renditions, error, processing time
  (`compute_s`) and `estimated_cost_usd`. `transcoder_available: false` means the core has no
  `VIDEO_TRANSCODER` binding: videos stay queued. A binding without a `containers` entry fails
  each video ("Video processing is not available on this installation"): use "retry" once
  Containers are configured.
- Admin preview (`courses:read`): `GET /courseVideos/{id}/hls/master.m3u8` (playlists point to
  the same route, segments support `Range`, poster at `…/hls/poster.jpg`) and the original at
  `GET /courseVideos/{id}/source` (with `Range`). Any other file name under `hls/` is refused
  (422). Students get the video from the portal with signed URLs (portal milestone).
- `DELETE /courseVideos/{id}` moves a video to the trash and stops its processing. Deleting a
  lesson takes its videos along; a video waiting or being processed comes back `failed` with a
  restore, to be processed again with "retry".

**Times and costs.** The container is a `standard-4` instance (4 vCPU, 12 GiB, 20 GB disk).
The time of every job is saved (`compute_s`) and shown with the video. Measured on 16/12/2026
with the real container in the local Docker, limited to 4 CPUs and 12 GiB (AMD EPYC 4244P
threads, not Cloudflare vCPUs): a 1080p H.264 source of 3 minutes (130 MB) took 69.5 s with
3 renditions, about 0.39 times its length, with the 4 CPUs 96% busy (267 CPU-seconds) and 1.3 GiB
of memory at most. One hour of 1080p source is therefore about 23 minutes of container time:

| Per hour of 1080p source       | Use             | Price                     | Cost            |
| ------------------------------ | --------------- | ------------------------- | --------------- |
| CPU (billed on active use)     | 89 vCPU-minutes | $0.000020 per vCPU-second | $0.107          |
| Memory (billed as provisioned) | 4.6 GiB-hours   | $0.0000025 per GiB-second | $0.042          |
| Disk (billed as provisioned)   | 7.7 GB-hours    | $0.00000007 per GB-second | $0.002          |
| **Total**                      |                 |                           | **about $0.15** |

Assume up to $0.23 if Cloudflare vCPUs are 1.5 times slower than the measuring machine. The
monthly allowance of the Workers paid plan (375 vCPU-minutes, 25 GiB-hours, 200 GB-hours)
covers about 4 hours of 1080p source a month. HDR sources (tone mapping) take two to three times
longer; 720p and smaller sources much less. `estimated_cost_usd` on each video is an upper bound
(job time × all 4 vCPUs busy, $0.0001114 per second); a retried job only shows its last attempt.
Other measured jobs (3 renditions unless noted, two jobs at a time, CPUs not limited): 40 s
1080p in 7.4 s, 25 s portrait 1080x1920 in 10.7 s, 20 s HEVC 10-bit HDR in 12.3 s, 30 s 720p at
variable frame rate in 4.4 s (2 renditions), 15 s 360p WebM without audio in 2.3 s (1
rendition).

The renditions take about 4.5 GB per hour of 1080p video (all three together, almost
independent of the source size), so R2 storage is about $0.07 a month per hour of video plus
the original, which is kept. The test sources (synthetic, high bitrate) gave renditions 1.5 to
1.9 times their size for H.264 and 2.65 times for HEVC; a phone video at 15-20 Mbps gives
renditions smaller than its source. Container egress costs $0.025 per GB beyond the 1 TB
included each month in North America and Europe ($0.05 per GB beyond 500 GB in Oceania, Korea
and Taiwan, $0.04 per GB beyond 500 GB elsewhere; checked on the Containers pricing page on
16/12/2026); if the files sent to R2 through the gateway count as egress, that is about $0.11 per
hour of 1080p video at the North America and Europe price.

**Setup.** The core worker binds the `VideoTranscoder` Durable Object (`VIDEO_TRANSCODER`) and
declares the container application in `containers` (`deploy/*`, `apps/core/wrangler.jsonc`),
so every `wrangler deploy` needs Containers on the account (Workers paid plan).

- **Image.** A public Docker Hub image with an immutable version tag, built from
  `containers/video-transcoder/`:
  `docker buildx build --platform linux/amd64 -t docker.io/<namespace>/amable-video-transcoder:<version> --push containers/video-transcoder`.
  The configs point to `docker.io/ratne/amable-video-transcoder:1.1.0` (published, public). A new
  image version gets a new tag: publish it before merging to `main`, then update the configs and
  the control plane manifest together. Cloudflare does not cache Docker Hub images and anonymous pulls are
  rate limited, so configure read-only credentials with
  `wrangler containers registries configure docker.io` when you can.
- **`VIDEO_TRANSCODE_CONCURRENCY`** (var of the core worker, default 2, 1 to 50): how many
  videos are processed at the same time for the whole installation, one `standard-4` container
  each. Keep it below `max_instances` of the `containers` entry (3 in the shipped configs): the
  spare instance lets the next job start while the previous container is still exiting. Raise
  both together for faster queues, the cost per video stays the same.
- **Local.** `node scripts/dev.mjs` runs without containers (and without Docker): videos fail
  with "Video processing is not available on this installation". With
  `node scripts/dev.mjs --containers` it builds the image from
  `containers/video-transcoder/Dockerfile` and runs the real processing in the local Docker. On Linux the container reaches the worker through a listener
  that `wrangler dev` opens on the Docker bridge address (172.17.0.1, random port): a host
  firewall that drops incoming traffic (ufw default) makes every job hang on "download retry"
  until it is allowed, for example
  `sudo iptables -I INPUT -i docker0 -s 172.17.0.0/16 -d 172.17.0.1 -p tcp --dport 32768:60999 -j ACCEPT`
  (remove it with `-D` afterwards).
- **Rollback.** This release adds the `VideoTranscoder` Durable Object class (migration `v4` of
  the core config). A self-hosted core cannot go back below this release with the setup script: a
  build without the class fails to deploy while the migration exists. To undo it, redeploy a build
  that still exports `VideoTranscoder`, or ship a migration with `deleted_classes` (it deletes the
  objects and their state).

## Uploads for agents: URL import, upload links, inline files

An MCP call carries at most 4 MiB, so agents cannot send a video inside it. Three other ways in,
all ending in exactly the completion code of a browser upload (`finishVideoUpload` /
`finishFileUpload`: magic bytes, WebVTT tracks, slot rules, processing queue):

**Import from a URL** (`courses:write`, risk class `publish` + outbound for agent keys).
`POST /courseLessons/{id}/video/import` with `{url, locale?, filename?}` answers 202 with the
video `importing`; `POST /courseLessons/{id}/files/import` with `{url, role?, locale?, filename?}`
answers 202 with the import, read again with `GET /courseLessonFileImports/{id}` (`importing`,
`done` with the `file`, `failed` with `error`; kept 7 days). Without `filename` the last part of
the URL path is used when it looks like a file name (at most 100 characters, with an
extension), else `video.mp4` / `file.bin`: a path like `/download/<token>` never reaches the
audit or the status.

- The URL must be public http(s) on ports 80/443: private, loopback, link-local (cloud metadata),
  CGNAT and internal host names are refused (422 `invalid_url` with the reason). The download
  goes through the SSRF-safe fetch (`safeFetchStream` of `@amable/auth/security`): redirects are
  followed by hand, at most 5, each hop checked again.
- It runs in the alarms of a `CourseImporter` Durable Object (one per import, migration `v5`),
  never in the request: the bytes stream into R2 multipart parts of 10 MiB (never the whole file
  in memory), with a checkpoint after each part. A run lasts at most 10 minutes; the rest
  continues in the next alarm with `Range: bytes=<received>-` and `If-Range` (a file that changed
  starts over). A server without `Range` support must send the file in one run (14 minutes):
  an interrupted download starts again from the first byte, at most twice, then fails with a
  message that says so. Server errors and dropped connections are tried up to 5 times (waits of
  30 s, 1, 2 and 4 minutes); a 4xx answer, a blocked hop, a file over the limit (announced by
  `Content-Length` or counted while streaming: 10 GiB videos, 500 MB files, 2 MB chapter and
  subtitle tracks) or an empty file fail at once. A resumed answer of another total size starts
  over (a changed file without validator); a server that announces `Accept-Ranges` but sends the
  whole file again gets the rest of that run without splitting it. Parts that can no longer be
  joined are aborted and downloaded again, within the same two restarts; a join whose answer
  was lost is found on R2.
- While it imports, the video shows `progress` (share downloaded, null without a
  `Content-Length`) and `source_size`. A failed import leaves the video in the trash with
  `status: failed` and the reason in `error`; deleting or replacing the video, or deleting its
  lesson, stops the import and leaves the video `failed` with the reason (a lesson restored
  brings the video back `failed`; it can only be uploaded or imported again). A run that stopped
  after the video was received but before its processing job was queued queues it at the next
  alarm. The admin shows "Download dal link…" with the percentage.
- Audit: `courses.video_import_started`, `courses.video_imported` (or `courses.video_refused`),
  `courses.video_import_failed`, `courses.file_import_started`, `courses.file_imported`,
  `courses.file_import_failed`, with the host of the URL only: the full address (it may carry a
  signed query string) lives only in the storage of its importer and is never shown.
- Local tests: with `ENVIRONMENT=dev` and `COURSE_IMPORTS_ALLOW_LOOPBACK=true` the importer also
  reads `http://localhost`, `127.0.0.1` and `[::1]` on any port (no redirects there). Ignored
  everywhere else.

**Upload links for local files** (`courses:write`, risk class `publish`).
`POST /courseLessons/{id}/video/upload-url` with `{filename, size, locale?}` (same slot rules
as an upload) and `POST /courseLessons/{id}/files/upload-url` with
`{filename, size, role?, locale?}` answer `{video_id | file_id, upload_url_template, part_size,
parts, complete_url, abort_url, expires_at, curl}`. The links live under
`/api/course-uploads/<token>/…`, outside the session, API key and CSRF guards:

1. `PUT …/parts/{n}` with the raw bytes and `Content-Length` (411 without it); every part but the
   last has exactly `part_size` bytes, the last one the rest (400 / 413 otherwise); answers
   `{part, etag}`;
2. `POST …/complete` with `{"parts": [{part, etag}, …]}` completes like the browser; every part
   from 1 to `parts` exactly once, else 422 `incomplete_upload` and the upload stays open (R2
   would join a subset into a truncated file);
3. `DELETE …` cancels.

The token is stateless: tenant, video or file, R2 upload id, size, expiry (24 hours) and the
user who asked, signed with HMAC-SHA256 under a key derived from `AUTH_ENCRYPTION_KEY`. It opens
only that one upload: another video, another workspace, a changed size or expiry, another key
are 401 `upload_link_invalid`, an old link 401 `upload_link_expired`, a completed or cancelled
upload 409. The token is never stored nor audited; parts are rate limited like an API key.
`curl` is a ready bash/zsh example (`dd` + `curl --data-binary @-`, then the completion with the
collected answers, only when every part was sent; no inline comments, so it also runs pasted
into an interactive zsh). A track link above 2 MB is refused (413).

**Small attachments in one call** (`courses:write`, risk class `publish`).
`POST /courseLessons/{id}/files/inline?filename=&role=&locale=` with the raw bytes (MCP:
`body_base64`) up to 3 MiB (413 above; through MCP keep it below about 2.9 MiB, base64 adds a
third). Audit `courses.file_uploaded` with `via: inline`.

- **Rollback.** The `CourseImporter` class comes with migration `v5`: going back below this
  release needs a build that still exports it, or a migration with `deleted_classes`.

## Progress, events and automation triggers

### Progress

The portal player calls `POST /portal/api/lessons/{id}/progress` every 30 seconds of playback and
on pause, end and page hide (`{video_id, position_s, watched_delta_s, duration_s, reason}`; the
last one with `fetch` `keepalive`, since `sendBeacon` cannot send the CSRF header; the seconds
are the steps of the video's `timeupdate` while it plays, seeks excluded), and
"Mark as completed" calls `POST /portal/api/lessons/{id}/complete {completed}`. Both need the
CSRF header like every portal write and are limited to 120 calls a minute per contact (then a
neutral 429). The core checks:

- the lesson is visible to the student, through its own chain only (403 otherwise);
- `video_id` is the ready video the lesson gives this student (their language slot, else the base
  one): another id, a replaced or a processing video is a 422;
- the position is clamped to the video length (the server's, the client's only when unknown);
  the seconds played count up to `min(60, seconds since the previous call + 5)`, 35 on the first
  call of the lesson, so a client cannot inflate the watched time. The 5 seconds of slack are
  counted from where the credited time has reached, so a burst of calls gets them once, not once
  per call.

A lesson is completed automatically when the furthest position reaches the portal threshold
(`completion_threshold`, default 90%) or the video ends, or by hand. Positions belong to the video
they were played on: when the student gets another video (a replacement, a language slot added or
removed, another language chosen) the furthest position and the resume point start again from
that video, while the time watched and a completion stay. "Not completed" undoes it;
after an undo the threshold does not complete the lesson again, only the end of the video or the
button. A course is completed when every **published** lesson is completed (DC-9); its
percentage is completed published lessons over published lessons, rounded down. Lessons
published later reopen a completed course. The lesson answer has
`progress {last_position_s, watched_s, completed, resume_s}`: the player resumes from `resume_s`
(the last position past 10 seconds and before 95%). Catalog and course answers carry `percent`,
the course its lesson states (`started`, `completed`).

The enrollments keep `completed_lessons` and `watched_s` (lessons not in the trash) for the
sorted student lists. No request reads or writes every enrollment of a course (large courses,
tested with 60,000 students and 20 lessons):

- a student call recomputes only that student's enrollment;
- publishing, unpublishing, deleting or restoring a lesson (also with its module) moves the
  counters of the students who have progress on it, in one set-based update, and then the
  completion of the enrollments whose state changes (partial indexes of the completed and not
  completed enrollments: a new lesson reopens exactly the completed courses, no other row is
  read);
- deleting or restoring a course or an event changes every enrollment of the course: the request
  only queues a rebuild, which the TenantDb alarm runs 5,000 enrollments per wake, 1,000 per
  transaction, in contact order with a saved cursor, waking again at once until done (a minute
  later after an error). Until it reaches a student, that student's counters keep the old values
  (a restored course shows 0% for a moment); lesson changes made meanwhile apply to everyone and
  the rebuild still ends exact.

A contact merge moves the progress to the
target; a lesson or course both have becomes one row (the time of both, a completion of either
with the events it already sent, the earliest start, the positions of the newest call), so the
same person never gets `course.lesson_completed` or `course.completed` twice. An erasure deletes
it, and the access export
(`POST /contacts/{id}/data-request`, field `portal.progress`) lists it.

### Statistics

| Route                               | Permission                                                               | What                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `GET /courses/{id}/students`        | `courses:read` + `contacts:read`                                         | Enrolled contacts with percent, completed lessons, time watched, start, last activity, end  |
| `GET /courses/{id}/students/export` | `courses:read` + `contacts:read` + `contacts:export` or `reports:export` | The same list as CSV, streamed, audited as `courses.students_exported`                      |
| `GET /courses/{id}/report`          | `courses:read`                                                           | Per lesson: started, completed, average seconds played, average point reached in the video  |
| `GET /contacts/{id}/courses`        | `courses:read` + `contacts:read`                                         | Every course the contact started with all its lessons (started, completed, auto or by hand) |

The student list filters with `q` (name or primary email), sorts on the enrollment counters
(`sort=last_activity|progress|watched`, `direction=desc` by default) with a keyset cursor (the
value and the contact id, so ties never repeat or skip a row) and counts the matches with
`include_total=true` (without `q` the total comes from the report totals, so no count runs over
the course). Deleted contacts are left out of the list, the report and the counts. The
CSV takes only `q` and lists the students in contact order, which does not move while students
keep watching during a long export (the counters would). It has one row per student
(`contact_id, name, email, progress_percent, completed_lessons, published_lessons, watched,
watched_seconds, started_at, last_activity_at, completed_at`), dates as DD/MM/YYYY in the workspace
time zone, `watched` as H:MM:SS, and cells that a spreadsheet would run as a formula start with
`'`. In the report, "started" counts every student with a progress row (also those who only
marked the lesson completed); the average time and the average point reached in the video count
only the students who played it. The report reads one row per lesson: started, completed, the
rows with a video length and the sums of time watched and of the point reached are kept by
SQLite triggers on every progress write, merge, erasure and purge, and when a contact moves in or
out of the trash (`course_lesson_stats`, `course_stats` with the students and completions of the
course, migration 0046). A backup restore empties them and queues a rebuild of every course
(counters and figures) on the alarm; while it runs the report of a course can be partial and the
student total is counted on the rows instead.

In the admin, the course page has the **Students** tab (search, sort by progress, time watched or
last activity, a click opens the contact, "Export CSV" only with the export permission) and the
**Report** tab (totals and one row per lesson with the started and completed bars). The contact
page has a **Courses** tab with the progress of each course (lessons on demand) above the portal
account, and counts the courses started.

### Events

| Event                     | Payload                                                 | When                                                                            |
| ------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `course.started`          | `contactId`, `courseId`                                 | First activity of the contact in the course (a player call or a completion)     |
| `course.lesson_completed` | `contactId`, `courseId`, `moduleId`, `lessonId`, `mode` | First completion of the lesson by the contact (`auto` or `manual`), never again |
| `course.completed`        | `contactId`, `courseId`                                 | Every published lesson completed, once per enrollment                           |
| `course.lesson_published` | `courseId`, `moduleId`, `lessonId`, `publishedAt`       | A lesson becomes published while its course is already published                |

The student events land on the contact timeline. Publishing a course (the launch) sends nothing
for the lessons it already has: announce a launch with a broadcast or an automation on the
access tag. Withdrawing a lesson and publishing it again sends a new `course.lesson_published`
with the new `publishedAt`. An undo followed by a new completion changes the state but sends no
event. Webhooks and apps receive the `course.*` events with `courses:read`.

### Automation triggers

| Goal trigger       | Event                     | Filters                                         |
| ------------------ | ------------------------- | ----------------------------------------------- |
| `course_started`   | `course.started`          | `course_ids`                                    |
| `lesson_completed` | `course.lesson_completed` | `course_ids`, `lesson_ids` (both when both set) |
| `course_completed` | `course.completed`        | `course_ids`                                    |
| `lesson_published` | `course.lesson_published` | `course_ids`                                    |

A missing or empty list matches every course or lesson. Unknown IDs are `unknown_reference`
warnings, shown to users who can read courses (`courses:read`). The editor picks courses from
the course list and lessons from the outline of the chosen courses.

`course.lesson_published` names no contact. When a published automation has a matching
`lesson_published` goal, the engine queues a `lesson_audience` job that reads the contacts who
can see the lesson 500 at a time (`courses.lessonAudience`, keyset on the contact id, the same
access rules as the portal: every live contact for open content, otherwise only holders of a live
include tag), 2,000 per run with a one second pause between runs. Each contact gets its own event
with the id `lesson_published:<lessonId>:<publishedAt>:<contactId>`, so it reaches every
matching automation once per publication and the re-entry setting applies as usual (a lesson
published again starts a new round). There is no cap: 25,000 contacts take 13 runs. The cursor is
saved with each page, so a failed run resumes where it stopped. The walk waits while outbound
work is on hold (like date anniversaries), stops when no published automation listens anymore,
and finds nobody once the lesson is withdrawn or in the trash. Each page also checks the
publication: a walk of a withdrawn publication ends even if the lesson is published again before
its next page (the new publication has its own walk). A publication made with an agent
key without outbound permission starts no walk.

## Known limits

- Two deletes in the same millisecond share a trash timestamp, so restoring one also restores
  the other.
- Restoring a workspace backup brings back the rows, not the R2 files. Files and video renditions
  uploaded after the backup stay in R2 without a row and are never purged; a video that was ready
  in the backup but whose files were purged since plays nothing (upload it again). Videos the
  backup has as waiting or processing go back to the processing queue.
- The native player fallback of old iPhones was checked with the app and a WebKit browser without
  Media Source, not on a real iPhone with iOS 15 or 16.
- Every request for an attachment counts as a portal read, `Range` requests included: a browser
  viewer that loads a large PDF in many pieces can reach the 120 a minute of the session and get
  a 429 for a minute.
- The report averages are running sums of floating point numbers: after millions of updates a
  percentage could differ by one from a recount (a backup restore recounts them).
- The time watched counts the media time played (any speed) as the player reports it, capped
  by the server at the time passed since the previous call plus 5 seconds: at double speed it
  grows slower than the video advances.
- Course percentage and completion count every **published** lesson of the course (DC-9), also
  the ones a student cannot see: a student whose tags open only some lessons (a preview lesson,
  a module) never reaches 100% and never triggers `course.completed`, while the portal lists only
  the lessons they see. Give the whole course to whoever should be able to complete it.
- A list cursor carries the sort value and the contact ID, not the sort: reused with another
  `sort` it returns a valid but meaningless page.
- The student list sorts on counters that change while students watch: a student already shown
  can come back on the next page and one not shown yet can move before the cursor of the page and
  appear only when the list is read again from the first page.
- Deinterlacing trusts the field order written in the video file: progressive content stored as
  interlaced (PsF, some camcorders) is deinterlaced too and loses a little vertical detail, and an
  interlaced video with a rotation (filmed sideways) is not deinterlaced and keeps its comb lines.
- A backup restored while a video was importing from a URL brings the video back `importing`
  without its importer: delete it and import or upload it again. An upload link keeps working
  until it expires (24 hours) even if the user who asked for it loses the permission meanwhile;
  cancel the upload (its `abort_url`) or delete the video to stop it.
- `lesson_published` starts a walk only when the **published** version of an automation listens:
  contacts still on an older version that waits for it are reached only if the published version
  listens too.
