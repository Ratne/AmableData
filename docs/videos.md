# Videos

The Videos module hosts videos and shows them on any website with one embed code: a player made for
sales pages, calls to action at a second of the video, page content that appears with them, viewing
statistics, and events on the contacts of the CRM. Videos of the course lessons are another module
([Courses](courses.md)); the two share the upload, import and processing code.

This page describes how the module works, its API and the page script. The contracts are the Zod
schemas in `packages/api-types/src/videos/`.

## Contents

1. [Where the code lives](#where-the-code-lives)
2. [Model](#model)
3. [Upload, import and processing](#upload-import-and-processing)
4. [Public routes](#public-routes)
5. [Viewing events and statistics](#viewing-events-and-statistics)
6. [Who is watching](#who-is-watching)
7. [REST API](#rest-api)
8. [Page script](#page-script)
9. [MCP](#mcp)
10. [Trash and clean-up](#trash-and-clean-up)
11. [Limits](#limits)

## Where the code lives

| Piece                                                      | Where                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Tables (TenantDb)                                          | `packages/db/src/migrations/tenant/0073_videos.ts`                                        |
| Kind of the processing jobs (installation D1)              | `packages/db/src/migrations/installation/0026_video_jobs_kind.ts`                         |
| Settings of a video, REST schemas, public contract         | `packages/api-types/src/videos/` (`definition.ts`, `index.ts`, `public.ts`)               |
| Ops: videos, folders, templates, captions, galleries       | `apps/core/src/videos/videos.ts`, `captions.ts`, `model.ts`                               |
| Ops: versions of the file                                  | `apps/core/src/videos/sources.ts`                                                         |
| REST v2 routes                                             | `apps/core/src/videos/api.ts`, `uploads-api.ts` (OpenAPI document "publishing")           |
| Uploads, imports, processing shared with the lesson videos | `apps/core/src/courses/` (`videos-api.ts`, `imports.ts`, `upload-links.ts`, `transcode/`) |
| Public facts for the edge, events in                       | `apps/core/src/videos/gateway.ts`, `delivery.ts`                                          |
| Events consumer, daily totals, statistics                  | `apps/core/src/videos/consumer.ts`, `ingest.ts`, `stats.ts`                               |
| Names for the automation steps                             | `apps/core/src/videos/automation.ts`                                                      |
| Clean-up                                                   | `apps/core/src/videos/purge.ts`, called by `apps/core/src/archive/scheduler.ts`           |
| Public routes and signatures                               | `apps/edge/src/video/` (`routes.ts`, `sign.ts`)                                           |
| Player                                                     | `packages/video-embed`                                                                    |
| Domain events                                              | `packages/core/src/videos-events.ts`                                                      |
| MCP reference                                              | `apps/core/src/mcp/reference/videos.ts`                                                   |

## Model

- **Video** (`videos`): name, folder, settings (`definition`, one JSON document) and `embed_id`,
  21 random characters. The embed id never changes, so a page never needs a new code.
- **Version** (`video_sources`): a file of the video. At most one version is `ready` and live, the
  one visitors watch (`source`), and at most one is in any other state (`pending`): `uploading`,
  `importing`, `queued`, `processing` or `failed`. A new upload or import drops the pending one.
- **Replacing the file** is a new upload or import on the same video. Visitors keep the current
  version until the new one is ready; who is watching the old one has 48 hours to finish. The
  embed code, the settings and the statistics stay. `warnings` lists the calls to action, moments
  and chapters that now start after the end of the video.
- **Settings** hold the player (playback, controls, look, texts), the poster, chapters, calls to
  action, moments, the image shown on pause (`exit`), the expiry and the allowed domains.
- **Calls to action** (`ctas`) are a `button`, a CRM `form`, a CRM checkout (`product`) or custom
  `html`, shown from `start_s` to `end_s` in one of three places: `below`, `overlay_bottom`,
  `overlay_center`. Two in the same place cannot be on screen together. Any of them may have a
  countdown. Writing HTML needs the permission `videos:html`.
- **Moments** are named seconds: counted in the statistics, they start automations.
- **Ids of calls to action and moments** are made by the server when missing and stay when the item is
  renamed or moved: statistics and automations follow the id.
- **Templates** store the player settings only; applying one copies them on the video.
- **Galleries** are ordered lists of videos with an embed code of their own.

Permissions: `videos:read`, `videos:write` and `videos:html` (custom HTML, which runs on the pages
of the customers). Every write is in the audit log (`videos.*`), except the single parts of an upload.

## Upload, import and processing

A file arrives in three ways: in parts from the browser or a script, from a public URL downloaded by
the server, or with signed links that need no API key. Formats: MP4, MOV, WebM and Matroska, found
from the content, up to 10 GiB.

The processing is the one of the lesson videos: a container makes HLS renditions at 1080p, 720p and
480p, never above the source, and a poster. The queue (`video_jobs`) is shared by the whole
installation and the `kind` of a job (`course` or `video`) says which tables and folders it uses.
Slots, retries, sizes accepted, times and costs are in
[Courses, Video upload and processing](courses.md#video-upload-and-processing).

Files live on R2 under `tenants/<tenantId>/videos/<versionId>/`: `source.<ext>` (the original, never
served to visitors) and `hls/<jobId>/` (playlists, segments, `poster.jpg`).

## Public routes

All on the edge worker, on every hostname that serves the public pages of the installation.

| Route                                         | Answer                                                                                           |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /video.js`                               | The player. One script for any number of videos and galleries of the page                        |
| `GET /video-hls.js`                           | HLS engine, loaded by the player when a video starts                                             |
| `GET /vd/:slug/:embedId`                      | Page with only the player, for iframes and direct links (`noindex`)                              |
| `GET /vd/:slug/:embedId/config`               | State (`ready`, `processing`, `expired`), playlist, poster, captions and settings for the player |
| `GET /vd/:slug/:embedId/hls/:jobId/:file`     | Playlists and segments (`Range` supported)                                                       |
| `GET /vd/:slug/:embedId/poster.jpg`           | Poster of the version online, or a redirect to the custom image (emails, previews)               |
| `GET /vd/:slug/:embedId/captions/:locale.vtt` | Captions of a language                                                                           |
| `POST /vd/:slug/:embedId/events`              | Viewing events; 204 when accepted                                                                |
| `GET /vd/:slug/gallery/:embedId`              | Videos of a gallery that can be watched now                                                      |

The public configuration has no internal names of the calls to action and no list of allowed domains.
An unknown or deleted video is a 404. After the expiry `config` answers `expired` with the text or the
address to go to, and files and captions are a 410. The poster is always public, also after the expiry
and with allowed domains: emails and previews use it.

**Allowed domains.** With an empty list any website may show the video and its files are public. With a
list, `config`, captions and events check the `Origin` or `Referer` of the page (subdomains included;
the landing pages of the workspace are always allowed, on its connected domains and at `/p/<slug>`) and answer 403 `domain_not_allowed` to the
others. Files then need a signature, `?e=<expiry>&s=<signature>`: an HMAC with a key derived from
`EDGE_GATEWAY_SECRET`, bound to workspace, video and processing job, valid for 4 hours. The edge puts it on
every name inside the playlists, and the player asks for a new one 5 minutes before the end
(`renew_at`). The page `/vd/:slug/:embedId` opens only in a frame of an allowed website. This stops
other websites from using the video; it is not copy protection: who copies a signed address can use
it until it expires.

**Caches.** The facts of a video are kept in the public cache of the edge for 30 seconds, one copy
for every hostname, with the tag `video:<embedId>`; editing the video or its captions empties it, so
pages change within a minute. A gallery has a tag of its own: a change to one of its videos shows there
when the 30 seconds are over. In the browser `config` is `no-store`, a gallery lasts 30 seconds,
captions an hour (their address changes with the video), `poster.jpg` 5 minutes. Files never change
content (each processing job has its own folder): 24 hours in the browser, 30 days in the edge cache;
signed playlists are `no-store`. Expiry, domains and signatures are checked on every request,
outside the cache. When the core is down, the edge keeps serving the videos it has in cache for up to an hour.

## Viewing events and statistics

```
player ─▶ POST …/events ─▶ edge ─▶ core (who is it?) ─▶ queue events-rollup ─▶ TenantDb (daily totals)
                                                                          └─▶ automations, webhooks, timeline
```

The player sends one message about every 20 seconds and one for each thing that happens: shown, silent
start, play, percent, moment, call to action shown or clicked, end. The queue carries neither IP
address nor email: the browser is a hash, the contact an id. The consumer writes totals per video and
day (UTC), never a row per event; besides them it keeps the ids of the messages already counted, the
hashes of the viewers of the day and, for known contacts, what goes on their timeline. A message delivered twice counts once. A message that cannot be
counted is tried 4 times in all, then it is lost and reported as an error (the queue has no dead
letters).

The events come from a public address, so every number has a ceiling:

| Ceiling                                                                  | Value                                 |
| ------------------------------------------------------------------------ | ------------------------------------- |
| Messages per IP address and workspace                                    | 120 a minute (then 429)               |
| Size of a message                                                        | 16 KB, 50 events                      |
| Messages counted per video and day (`VIDEO_DAILY_MESSAGES_MAX`)          | 500,000                               |
| Viewers counted one by one per video and day (`VIDEO_DAILY_VIEWERS_MAX`) | 50,000, then `viewers_capped`         |
| Websites told apart per video and day                                    | 200, the others together as `(other)` |

Reading the statistics (`GET /videos/{id}/stats?days=30`, 1 to 90 days):

- `loads` are the players shown, `previews` the silent automatic starts, `plays` the starts with
  sound. A silent start is never a play.
- `play_rate` is plays over loads, `unmute_rate` plays over previews, `completion_rate` completes
  over plays, all from 0 to 1. A video is completed at `playback.completion_percent` (95 by default).
- `viewers` is the sum of the different viewers of each day: a person who comes back on another day counts
  again.
- `retention` has the visits that watched each step of the version online now, in at most 100 steps of
  at least 2 seconds. A replacement starts a new curve; `replaced_at` says when.
- `ctas` and `moments` also list what is no longer on the video (`removed`).

Moments, percents and the end follow the position in the video, not the seconds watched: who jumps to
second 900 has reached the moment at 880. All of them count only with sound, and what is already behind
when the sound starts is not counted. The page script and the page content follow the silent start too.

## Who is watching

From the strongest proof to the weakest:

1. the signed token that every tracked link of a CRM email carries (`_amb_c`): **verified**;
2. the visitor the tracker of the page linked to a contact through an email link, a form or a booking:
   **verified**;
3. `em` or `email` in the address of the page (`https://www.example.com/offer?em=ada@example.com`):
   **declared**;
4. the visitor the tracker knows only because the page told it an address (`identify`, `?email=`), a
   payment or the API: **declared**.

A form sent from the player links the browser to its contact from then on, verified. A declared
identity never replaces a proven one. Only contacts that already exist are linked: an unknown address
creates nothing, and the answer never says whether it exists. With `data-amable-consent="none"` the
player says nothing about who is watching: the visit is only in the totals.

What a contact does is recorded once a day per video (and per moment, percent, call to action):

| Event                   | When                        | Automation trigger      |
| ----------------------- | --------------------------- | ----------------------- |
| `video.play`            | Start with sound            | `video_played`          |
| `video.moment_reached`  | A named moment is reached   | `video_moment_reached`  |
| `video.percent_reached` | 25, 50, 75 or 95 percent    | `video_percent_reached` |
| `video.completed`       | The video is completed      | `video_completed`       |
| `video.cta_clicked`     | A call to action is clicked | `video_cta_clicked`     |

For a verified contact the event goes to the timeline, the automations and the outgoing webhooks. For a
declared one it is only on the timeline, marked "Identity not verified": anyone can type an address in a
URL. The workspace can choose to trust those addresses (`trust_email_param` of `/videoSettings`, off by
default); then they count as verified.

Triggers filter by video and by moment or call to action; without a filter they take any.
`video_percent_reached` always names one percent. An automation that names a deleted video, moment or call to action shows the same "unknown reference"
warning as the other triggers. Steps can use `videoId`, `embedId`, `videoName`, `momentId`, `momentName`,
`second` (of the moment), `percent`, `ctaId` and `ctaLabel` of the event; names are read when the event
starts the automation and are empty if the video is gone.

## REST API

Base address `/api/v2/t/{slug}`, with an API key that has `videos:read` and `videos:write`. The
full contract is in the API reference of the installation (`/docs/api`, "publishing").

```bash
API="https://crm.example.com/api/v2/t/acme"
KEY="amb_your_api_key"
post() { curl -sS -X POST "$API$1" -H "authorization: Bearer $KEY" -H 'content-type: application/json' -d "$2"; }
get() { curl -sS "$API$1" -H "authorization: Bearer $KEY"; }
```

**Create a video.** The embed code works at once: pages show the video when its file is ready.

```bash
ID=$(post /videos '{"name": "Launch video"}' | jq -r .id)
```

**Upload in parts.** Every part but the last has exactly `part_size` bytes.

```bash
FILE="launch.mp4"
SIZE=$(wc -c < "$FILE" | tr -d ' ')
UPLOAD=$(post "/videos/$ID/uploads" "{\"filename\": \"$FILE\", \"size\": $SIZE}")
UPLOAD_ID=$(jq -r .upload_id <<< "$UPLOAD")
PART_SIZE=$(jq -r .part_size <<< "$UPLOAD")
PARTS='[]'
for ((n = 1; (n - 1) * PART_SIZE < SIZE; n++)); do
  PART=$(dd if="$FILE" bs="$PART_SIZE" skip=$((n - 1)) count=1 2> /dev/null |
    curl -sS -X PUT "$API/videos/$ID/uploads/parts/$n?upload_id=$(jq -rn --arg u "$UPLOAD_ID" '$u | @uri')" \
      -H "authorization: Bearer $KEY" -H 'content-type: application/octet-stream' --data-binary @-)
  PARTS=$(jq -c --argjson part "$PART" '. + [$part]' <<< "$PARTS")
done
post "/videos/$ID/uploads/complete" \
  "$(jq -nc --arg id "$UPLOAD_ID" --argjson parts "$PARTS" '{upload_id: $id, parts: $parts}')"
```

**Signed link.** For a script or an agent that must not hold the API key: the links work only for this
upload, for 24 hours. `curl` in the answer is a ready script.

```bash
LINK=$(post "/videos/$ID/upload-url" "{\"filename\": \"$FILE\", \"size\": $SIZE}")
jq -r .curl <<< "$LINK" > upload.sh && bash upload.sh
```

**Import from a URL.** The server downloads the file in the background (202).

```bash
post "/videos/$ID/import" '{"url": "https://files.example.com/launch.mp4"}'
```

**Follow the processing.** `pending` becomes `source` when the version is ready; a failed one stays in
`pending` with its `error`, and `POST /videos/{id}/retry` processes it again.

```bash
get "/videos/$ID" | jq '{status, pending: .pending | {status, progress, error}?, source: .source.id?}'
```

**Change a call to action.** `PATCH` merges the sections of `definition`, but the lists (`ctas`, `moments`,
`chapters.items`, `allowed_domains`) are replaced whole: read the list, change it, send it all with the
ids it has. Here a button is added, then its text is changed.

```bash
patch() { curl -sS -X PATCH "$API$1" -H "authorization: Bearer $KEY" -H 'content-type: application/json' -d "$2"; }

CTAS=$(get "/videos/$ID" | jq -c '.definition.ctas + [{
  label: "Buy now", type: "button", start_s: 880,
  button: {text: "Buy now", url: "https://shop.example.com/buy"}
}]')
patch "/videos/$ID" "{\"definition\": {\"ctas\": $CTAS}}" > video.json

CTAS=$(jq -c '.definition.ctas | map(if .label == "Buy now" then .button.text = "Get the offer" else . end)' video.json)
patch "/videos/$ID" "{\"definition\": {\"ctas\": $CTAS}}"
```

**Embed code.** `html` for any page, `iframe` where scripts are not accepted, `reveal` and `script` as
examples.

```bash
get "/videos/$ID/embed" | jq -r .html
```

```html
<div data-amable-video="EMBED_ID" data-amable-tenant="acme"></div>
<script async src="https://go.example.com/video.js"></script>
```

**Statistics.**

```bash
get "/videos/$ID/stats?days=30" | jq '{totals, ctas}'
```

Also there: `/videoFolders`, `/videoTemplates`, `/videoGalleries`, `/videoSettings`, captions
(`PUT /videos/{id}/captions/{locale}`, WebVTT or SRT), `apply-template`, `restore`.

## Page script

The player has no settings to write in the page: everything comes from the video. What the page can do:

- show an element at a second: `hidden data-amable-show-at="EMBED_ID:SECONDS"`. At the next visits it
  is there at once. `data-amable-hide-at="EMBED_ID:SECONDS"` hides an element instead. `14:40` is the
  same as `880`. When the video cannot be shown (deleted, not allowed on that website, no answer) the
  elements to show appear at once: the page never stays without its button. An expired video keeps them
  hidden;
- keep nothing in the browser of the visitor: `data-amable-consent="none"` on the div of the video
  (no resume, every visit looks like the first one, and the viewer is never tied to a contact);
- run its own code with `amableVideo`. None of this works in the `iframe` code.

A complete page: a button hidden until second 880, and one call to a webhook of the page owner the
first time a visitor reaches it.

```html
<div data-amable-video="EMBED_ID" data-amable-tenant="acme"></div>
<script async src="https://go.example.com/video.js"></script>

<div data-amable-show-at="EMBED_ID:880" hidden>
  <a href="https://shop.example.com/buy">Buy now</a>
</div>

<script>
  window.amableVideo = window.amableVideo || {
    q: [],
    ready: function () {
      this.q.push(arguments);
    },
  };
  amableVideo.ready('EMBED_ID', function (video) {
    video.at(880, function (event) {
      // False when this browser had already reached the second in an earlier visit.
      if (!event.first) return;
      var params = new URLSearchParams(location.search);
      var email = params.get('em') || params.get('email');
      if (!email) return;
      fetch('https://hooks.example.com/offer-seen', {
        method: 'POST',
        mode: 'no-cors',
        keepalive: true,
        body: new URLSearchParams({ email: email, video: video.id, second: '880' }),
      });
    });
  });
</script>
```

The webhook receives a form (`email=…&video=…&second=880`) and does not have to allow other origins.
Anyone can call it with any address: use it for notes and notifications, not as proof. For actions that
need a proven identity use an automation with the trigger "Video moment reached" and an HTTP step.

`amableVideo.ready(embedId, callback)` can be called before or after the player has loaded. The callback
gets `video`:

| Member                                         | Use                                                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `seconds`, `duration`, `paused`, `muted` | State now                                                                                                                          |
| `play()`, `pause()`, `seek(seconds)`           | Commands                                                                                                                           |
| `at(seconds, fn)`                              | Runs `fn(event)` once in the visit, when that second is reached, or at once when this browser already got there; see `event.first` |
| `on(name, fn)`                                 | Listens to an event; returns the function that stops listening                                                                     |

Every event has `seconds`, `duration` and `percent`. Names for `on`: `previewstart` (silent start), `play`,
`pause`, `ended`, `time` (every second), `moment` (`moment_id`, `name`), `ctashown` and `ctaclicked` (`cta_id`),
`formsubmitted` (`cta_id`, `form_id`, `submission_id`), `revealed` (`element`). `amableVideo.get(embedId)` returns the
player already on the page, `amableVideo.identify({ email })` declares who is watching, like `em` in the address.

## MCP

Videos have no named tools, to stay within the 128 tools some clients accept. Agents use
`search_operations`, `describe_operation` and `call_operation`; the operation ids are
`publishing.<method>_videos…` (`publishing.post_videos`, `publishing.patch_videos_id`), and `_video_folders`,
`_video_templates`, `_video_galleries`, `_video_settings` for the rest. The resource
`amable://reference/videos`, for keys with a `videos:*` permission, explains files, calls to action,
placements, the page script, viewers and statistics, with ready examples. Files travel outside MCP: an
import from a URL or the signed upload link.

Risk classes of the agent keys: creating videos, folders, templates and galleries is `write`; whatever
visitors may see (editing a video, its file, its captions, a gallery) is `publish`; the import also needs
`outbound`; `/videoSettings` is `admin`; deleting folders, templates and galleries, and dropping the
version of a video that is not online yet, is `irreversible`. Creating a
video and working on folders and templates do not pause the scheduled sends of the workspace; every other
write of an agent key without `outbound` does ([MCP, Security](mcp.md#security)).

## Trash and clean-up

`DELETE /videos/{id}` moves a video to the trash: pages stop showing it and its processing stops.
`POST /videos/{id}/restore` brings it back for 30 days, then the daily pass deletes its files,
statistics and rows. The same pass deletes the files of replaced versions after 48 hours, marks as
failed the uploads not completed in 7 days, and forgets the hashes of the viewers of each day after 4
days and the contact of a browser 400 days after the last time it was recognised. Erasing a contact removes its links to browsers; the daily
totals hold nobody. Merging two contacts moves them.

## Limits

| Limit              | Value                                 |
| ------------------ | ------------------------------------- |
| File               | 10 GiB, 6 hours, 4K                   |
| Calls to action    | 50 a video                            |
| Moments            | 50 a video                            |
| Chapters           | 100 a video                           |
| Allowed domains    | 50 a video                            |
| Custom HTML        | 20,000 characters                     |
| Captions           | 30 languages, 500,000 characters each |
| Gallery            | 200 videos                            |
| Statistics         | 90 days at a time, UTC days           |
| Signed upload link | 24 hours                              |

- On the landing pages of the builder the scripts inside a custom HTML call to action do not run, unless
  the page also has an HTML widget or its own head code: the security policy of the page stops them.
  Text, images, links and buttons work, and on other websites the scripts run too.
- A video with allowed domains replaced while someone has it open for more than 4 hours goes on, at the
  same second, with the new version.
- No copy protection: the files of a video without allowed domains are public, and the allowed
  domains only stop other websites.
- The event of a call to action has no second: the average second of the clicks is in the statistics.
- Statistics are per day in UTC, not in the time zone of the workspace.
