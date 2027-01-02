import {
  VIDEO_CAPTION_MAX_CHARS,
  VIDEO_CTA_HTML_MAX,
  VIDEO_CTA_PLACEMENTS,
  VIDEO_CTA_TYPES,
  VIDEO_GALLERY_MAX_ITEMS,
  VIDEO_MAX_CAPTIONS,
  VIDEO_MAX_CHAPTERS,
  VIDEO_MAX_CTAS,
  VIDEO_MAX_DOMAINS,
  VIDEO_MAX_MOMENTS,
  VIDEO_STATS_MAX_DAYS,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { McpServer } from '@modelcontextprotocol/server';

const VIDEOS_REFERENCE_URI = 'amable://reference/videos';
const title = 'Videos reference';

const permissions: readonly Permission[] = ['videos:read', 'videos:write', 'videos:html'];

export function canReadVideosReference(granted: ReadonlySet<Permission>): boolean {
  return permissions.some((permission) => granted.has(permission));
}

/** How videos, calls to action, embed codes and statistics work (static, no workspace data). */
const videosReference = {
  tools:
    'Videos have no named tools: every operation runs with call_operation {id, path_params?, query?, body?}. describe_operation shows the full body of an operation.',
  model: {
    video:
      'A video has settings (definition), an embed_id that never changes, source (the version visitors watch) and pending (the version being uploaded, imported or processed, or the one that failed). Lesson videos of the courses are something else: see the courses reference.',
    status:
      'status: empty (no file yet), processing, ready, failed. A video that is ready stays ready while a replacement is processed.',
    replace:
      'To replace the file, import or upload again on the same video: same embed code and statistics, no change on the pages. Visitors keep the old version until the new one is ready. Another version still pending is dropped.',
  },
  files: {
    formats: 'MP4, MOV, WebM or Matroska, at most 10 GiB, detected from the content.',
    url: 'publishing.post_videos_id_import: the server downloads a public http(s) URL to the file itself (not to a web page that shows it). Agent keys need the outbound class too.',
    local:
      'publishing.post_videos_id_upload_url with filename and the exact size in bytes: signed links (24 hours, no API key) and curl, a ready bash/zsh script. Set F= to the local path and run it in a shell where the file is; after "part N failed" run it again with the same links. Never paste the links into records, messages or logs.',
    check:
      'publishing.get_videos_id every 30 to 60 seconds: pending.status goes uploading or importing, queued, processing (progress 0..1), then the version moves to source and status is ready. failed keeps the reason in pending.error: publishing.post_videos_id_retry processes the same file again, a failed import needs a new import. transcoder_available false: this installation cannot process videos.',
  },
  definition: {
    merge:
      'PATCH merges each section you send (playback, controls, appearance, texts, chapters, exit, expiry). Lists are replaced whole: ctas, moments, chapters.items, allowed_domains. To change one item, read the video, change it in the list and send the full list.',
    ids: 'Keep the id of every call to action and moment you send back: statistics and automations follow the id. Leave id out only on new ones. An item missing from the list is removed from the video.',
    ctas: {
      limits: `At most ${String(VIDEO_MAX_CTAS)}. Required: label (internal name, in the statistics), type, start_s and the object named like the type.`,
      types: VIDEO_CTA_TYPES,
      button: '{text, url, subtext?, new_tab?, color?, text_color?, size?: medium|large}',
      form: '{form_id, resume_on_submit?}: a form of the CRM (list them with publishing.get_forms). Who sends it is identified from then on.',
      product:
        '{checkout_id, text, subtext?, color?, text_color?}: a checkout of the CRM, opened over the page.',
      html: `{content, isolated?}: custom HTML, at most ${String(VIDEO_CTA_HTML_MAX)} characters. Needs the videos:html permission (403 without it); HTML already on the video can be sent back unchanged. isolated true runs it in a sandboxed frame.`,
      time: 'start_s and end_s are seconds of the video; end_s null: until the end.',
      placement: VIDEO_CTA_PLACEMENTS,
      overlaps:
        'Two calls to action in the same placement cannot be on screen together (422 on start_s): give the first an end_s or use another placement. With end_s null nothing else can start after it in the same placement.',
      behaviour:
        'sticky (default true): once shown it stays when the visitor goes back or returns. after_end (true): still there when the video ends. pause_on_show (false). once (false): only in the first visit that reaches it.',
      countdown:
        '{kind: relative, minutes} from when this visitor first saw it, or {kind: absolute, deadline} the same for everyone; on_expire hide, text (expired_text) or redirect (url).',
    },
    moments: `Named seconds {name, at_s, once?}, at most ${String(VIDEO_MAX_MOMENTS)}: counted in the statistics, they start automations (video_moment_reached). Reached by position: jumping past a moment counts, the silent start does not.`,
    chapters: `chapters: {items: [{title, start_s}] (at most ${String(VIDEO_MAX_CHAPTERS)}), show: menu|below|off, seek}.`,
    playback:
      'playback.autoplay muted (silent start with a prompt, the default), sound or off. controls.seeking never, returning or always. controls.bar_curve linear is real time.',
    expiry:
      'expiry: {at, mode: message|redirect, text, url}: after at the video shows the text or sends the visitor to url. at null removes it.',
    domains: `allowed_domains: websites that may show the video, subdomains included (at most ${String(VIDEO_MAX_DOMAINS)}); [] any. Landing pages of the workspace are always allowed.`,
    warnings:
      'warnings in the answers lists calls to action, moments and chapters that start after the end of the video: fix them, above all after a shorter replacement.',
  },
  captions: `publishing.put_videos_id_captions_locale: WebVTT or SRT text in content, a label such as Italiano, locale such as it or pt-BR. At most ${String(VIDEO_MAX_CAPTIONS)} languages, ${String(VIDEO_CAPTION_MAX_CHARS)} characters each.`,
  pages: {
    embed:
      'publishing.get_videos_id_embed returns the codes: html for any page (a div and one script, many videos can share the script), iframe only where scripts are not accepted (no page script, nothing revealed), reveal and script as examples. Pages show a change of the video within a minute.',
    reveal:
      'Any element of the page with hidden and data-amable-show-at="EMBED_ID:SECONDS" appears when the visitor reaches that second, and at once on later visits; data-amable-hide-at="EMBED_ID:SECONDS" hides it then. 14:40 is the same as 880.',
    script:
      'amableVideo.ready(EMBED_ID, function (video) { ... }) gives video.at(seconds, fn), video.on(name, fn), play(), pause(), seek(seconds), seconds, duration, paused, muted. at runs fn once in a visit, at once when this browser already got there; event.first is false when this browser had already reached that second in an earlier visit: use it for anything that must happen once, such as calling a webhook.',
    events:
      'previewstart, play, pause, ended, time (every second), moment, ctashown, ctaclicked, formsubmitted, revealed.',
    galleries: `publishing.post_video_galleries {name, layout: grid|playlist, items: [{video_id, title?}]} (at most ${String(VIDEO_GALLERY_MAX_ITEMS)}); publishing.get_video_galleries_id returns its code. items is replaced whole.`,
  },
  viewers: {
    verified:
      'A viewer is a verified contact when they come from a link of a CRM email, when the page tracker linked them through an email link, a form or a booking, or after they send a form of the player. Only verified viewers start automations and webhooks.',
    declared:
      'em or email in the page address (page?em=ada@example.com) only names the viewer: the contact timeline shows it as not verified and nothing starts. trust_email_param in publishing.patch_video_settings makes it count as verified: anyone can type an address, so ask the user first (risk class admin).',
    anonymous:
      'Everyone else is counted in the statistics without a name, and so is every visit where the div has data-amable-consent="none".',
    automations:
      'Goals video_played, video_moment_reached, video_percent_reached (25, 50, 75, 95), video_completed, video_cta_clicked: see amable://reference/automations. Each fact counts once a day per contact and video.',
  },
  stats: {
    read: `publishing.get_videos_id_stats with query.days (1 to ${String(VIDEO_STATS_MAX_DAYS)}, default 30, UTC days). New views take about a minute to appear.`,
    totals:
      'loads: players shown. previews: silent automatic starts, never plays. plays: starts with sound. play_rate = plays / loads, unmute_rate = plays / previews, completion_rate = completes / plays, all from 0 to 1. avg_watch_s: seconds with sound for each play.',
    viewers:
      'viewers adds up the different viewers of each day: the same person on two days counts twice. viewers_capped true: some day had more viewers than are counted one by one.',
    retention:
      'retention.points: visits that watched each step of the version online now; a replacement starts a new curve (replaced_at says when).',
    ctas: 'ctas: views, clicks, click_rate, avg_click_s (second of the video at the click). removed true: no longer on the video.',
  },
  risk: {
    write: 'Creating videos, folders, templates and galleries.',
    publish:
      'Everything visitors may see: editing a video, its file, its captions, a gallery, applying a template, trash and restore.',
    outbound: 'The import also needs outbound: the server fetches the URL.',
    admin: 'The video settings of the workspace.',
    irreversible:
      'Deleting folders, templates and galleries; dropping the version not online yet (the file must be sent again).',
  },
  workflows: {
    create_from_url: [
      { id: 'publishing.post_videos', body: { name: 'Launch video' } },
      {
        id: 'publishing.post_videos_id_import',
        path_params: { id: '<video_id>' },
        body: { url: 'https://files.example.com/launch.mp4' },
      },
      { id: 'publishing.get_videos_id', path_params: { id: '<video_id>' } },
      { id: 'publishing.get_videos_id_embed', path_params: { id: '<video_id>' } },
    ],
    upload_local_file: [
      {
        id: 'publishing.post_videos_id_upload_url',
        path_params: { id: '<video_id>' },
        body: { filename: 'launch.mp4', size: 734003200 },
      },
      'Run the curl script of the answer where the file is, then check with publishing.get_videos_id.',
    ],
    add_a_button: [
      'Read definition.ctas and keep what is there.',
      { id: 'publishing.get_videos_id', path_params: { id: '<video_id>' } },
      'Send the whole list: the existing items as they are, with their id, and the new one without id.',
      {
        id: 'publishing.patch_videos_id',
        path_params: { id: '<video_id>' },
        body: {
          definition: {
            ctas: [
              {
                id: '<cta_id>',
                label: 'Newsletter',
                type: 'form',
                start_s: 300,
                end_s: 880,
                form: { form_id: '<form_id>' },
              },
              {
                label: 'Buy now',
                type: 'button',
                start_s: 880,
                button: { text: 'Buy now', url: 'https://shop.example.com/buy' },
                countdown: { kind: 'relative', minutes: 15, text: 'The offer ends in' },
              },
            ],
          },
        },
      },
    ],
    read_statistics: [
      {
        id: 'publishing.get_videos_id_stats',
        path_params: { id: '<video_id>' },
        query: { days: 30 },
      },
    ],
  },
  call_operation: {
    videos: {
      list: 'publishing.get_videos',
      create: 'publishing.post_videos',
      get: 'publishing.get_videos_id',
      update: 'publishing.patch_videos_id',
      trash: 'publishing.delete_videos_id',
      restore: 'publishing.post_videos_id_restore',
      embed: 'publishing.get_videos_id_embed',
      stats: 'publishing.get_videos_id_stats',
      apply_template: 'publishing.post_videos_id_apply_template',
    },
    files: {
      import: 'publishing.post_videos_id_import',
      upload_url: 'publishing.post_videos_id_upload_url',
      retry: 'publishing.post_videos_id_retry',
      cancel: 'publishing.delete_videos_id_uploads',
    },
    captions: {
      get: 'publishing.get_videos_id_captions_locale',
      set: 'publishing.put_videos_id_captions_locale',
      delete: 'publishing.delete_videos_id_captions_locale',
    },
    folders: {
      list: 'publishing.get_video_folders',
      create: 'publishing.post_video_folders',
      rename: 'publishing.patch_video_folders_id',
      delete: 'publishing.delete_video_folders_id',
    },
    templates: {
      list: 'publishing.get_video_templates',
      create: 'publishing.post_video_templates',
      update: 'publishing.patch_video_templates_id',
      delete: 'publishing.delete_video_templates_id',
    },
    galleries: {
      list: 'publishing.get_video_galleries',
      create: 'publishing.post_video_galleries',
      get: 'publishing.get_video_galleries_id',
      update: 'publishing.patch_video_galleries_id',
      delete: 'publishing.delete_video_galleries_id',
    },
    settings: {
      get: 'publishing.get_video_settings',
      update: 'publishing.patch_video_settings',
    },
  },
};

export function registerVideosResources(server: McpServer, granted: ReadonlySet<Permission>): void {
  if (!canReadVideosReference(granted)) return;
  server.registerResource(
    'videos',
    VIDEOS_REFERENCE_URI,
    { title, mimeType: 'application/json' },
    () => ({
      contents: [
        {
          uri: VIDEOS_REFERENCE_URI,
          mimeType: 'application/json',
          text: JSON.stringify(videosReference),
        },
      ],
    }),
  );
}
