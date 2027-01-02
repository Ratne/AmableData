import type { Video, VideoEmbed } from '@amable/api-types';

/**
 * Codes to paste in a page. The embed id never changes: replacing the file or
 * the settings of the video never touches the pages that show it.
 */
export function videoEmbed(
  edge: string,
  tenant: string,
  video: Pick<Video, 'embed_id' | 'name' | 'source' | 'definition'>,
): VideoEmbed {
  const id = video.embed_id;
  const scriptUrl = `${edge}/video.js`;
  const width = video.source?.width ?? 16;
  const height = video.source?.height ?? 9;
  const title = video.name.replace(/[&"<>]/g, (c) => `&#${String(c.charCodeAt(0))};`);
  const second = video.definition.ctas[0]?.start_s ?? 60;
  return {
    embed_id: id,
    html: `<div data-amable-video="${id}" data-amable-tenant="${tenant}"></div>\n<script async src="${scriptUrl}"></script>`,
    iframe: `<iframe src="${edge}/vd/${tenant}/${id}" title="${title}" style="width:100%;aspect-ratio:${String(width)}/${String(height)};border:0" allow="autoplay; fullscreen" allowfullscreen></iframe>`,
    reveal: `<div data-amable-show-at="${id}:${String(second)}" hidden>\n  <!-- Shown at second ${String(second)} of the video -->\n</div>`,
    script: `<script>
window.amableVideo = window.amableVideo || { q: [], ready: function () { this.q.push(arguments); } };
amableVideo.ready('${id}', function (video) {
  video.at(${String(second)}, function () {
    // Runs once, when the visitor reaches second ${String(second)}.
  });
  video.on('time', function (event) {
    // Every second: event.seconds, event.duration, event.percent
  });
});
</script>`,
    script_url: scriptUrl,
  };
}

export const galleryEmbed = (edge: string, tenant: string, embedId: string): string =>
  `<div data-amable-video-gallery="${embedId}" data-amable-tenant="${tenant}"></div>\n<script async src="${edge}/video.js"></script>`;
