# Video transcoder container

Turns one uploaded lesson video into HLS (H.264 + AAC, MPEG-TS segments of 6 s, rungs 1080p /
720p / 480p on the short side) and exits. It runs as the container of the `VideoTranscoder`
Durable Object (spec: `plan/spec.md` §4.3-§4.4). No npm dependencies: Node 22 + ffmpeg.

Output at most 60 fps (sources above 60 fps on average go through `fps=60`; variable frame rate
under the cap keeps its timestamps). Each rung gets the lowest H.264 level (from 3.0) that fits
its size, frame rate and bitrate, for example 4.0 for 1080p30, 4.2 for 1080p60, 5.1 for a
1080x2338 phone screen at 60 fps. Interlaced sources (ffprobe `field_order` `tt`, `bb`, `tb`,
`bt`) are deinterlaced with `bwdif`, one frame per source frame; the poster too. Two limits:
a rotated interlaced source is not deinterlaced (ffmpeg turns the frames before the filter
graph, and `bwdif` on turned fields does worse than nothing), and progressive content stored as
interlaced (PsF, some camcorders) is deinterlaced too and loses a little vertical detail.

## Versions

The version is the image tag (`LABEL org.opencontainers.image.version` in the `Dockerfile`).
Published tags are immutable: every change gets a new one.

- `1.1.0`: 60 fps cap, H.264 level per rung, `bwdif` deinterlacing.
- `1.0.0`: first release (fixed level 4.1).

## Contract (version 1)

The Durable Object talks to the server on port 8080:

- `GET /health` → `200 {"ok":true}`
- `POST /transcode`
  `{version:1, jobId, videoId, sourceContainer:'mp4'|'mov'|'webm'|'mkv', sourceSize, ladder:[{name:'1080p', short:1080, bitrate:5000}, …], limits:{maxSegments}}`
  → `202` at once; `409 {"error":"busy"}` while a job runs; `409 {"error":"unsupported_version"}`
  for another version; `400` for a malformed job.

The container then only calls `http://transcode.internal` (no internet needed):

| Call                                                     | When                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /source` with `Range`                               | download to disk in 64 MiB chunks, resumed after a cut, final size checked against `sourceSize`  |
| `PUT /files/<name>` with `Content-Length`                | every finished segment as soon as ffmpeg renames it, then playlists, `master.m3u8`, `poster.jpg` |
| `POST /heartbeat {progress}`                             | at the start and every 30 s (0..1: download 10%, encode 85%, last uploads 5%)                    |
| `POST /complete {duration_s, width, height, renditions}` | after every upload; `renditions` come from the master playlist written by ffmpeg                 |
| `POST /fail {error, retriable}`                          | `retriable:false` for files the pipeline refuses (over 4K, over 6 h, over 120 fps, unreadable)   |

Any `409` from the gateway means the job was superseded: ffmpeg is killed and the process exits
without reporting. On `SIGTERM` (rollout) it kills ffmpeg, sends
`fail {error:'shutdown', retriable:true}` and exits. The process always exits after the job:
code 0 when the outcome was delivered (or superseded), 1 when it could not be delivered.

## Files

- `lib.mjs`: pure logic (job validation, ffprobe parsing, limits, ladder, ffmpeg arguments,
  playlist checks), unit tested.
- `gateway.mjs`: HTTP client of `transcode.internal` (retries with backoff, Range download).
- `server.mjs`: HTTP server, job run, uploader, heartbeats, signals.

## Build and test

```sh
docker build --platform linux/amd64 -t amable-video-transcoder:dev containers/video-transcoder
pnpm vitest run containers   # unit tests (no Docker, no network)
```

The image is the reference of the `containers` entry in the core wrangler configs; publishing it
(versioned tag) is described in `plan/spec.md` §4.6.
