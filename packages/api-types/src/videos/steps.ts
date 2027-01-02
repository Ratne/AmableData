/** Shared with the player on public pages: no validation library here. */

/** Statistics group the seconds of a video in at most 100 steps of at least 2 seconds. */
export const videoBucketSeconds = (durationS: number): number => Math.max(2, durationS / 100);
export const videoBucketCount = (durationS: number): number =>
  Math.max(1, Math.ceil(durationS / videoBucketSeconds(durationS) - 1e-9));

/** Points of the video reported once per visit. */
export const VIDEO_PERCENTS = [25, 50, 75, 95] as const;

/** What counts as a click in a call to action of custom HTML. */
export const VIDEO_CTA_CLICKABLE = 'a[href],button,input[type=submit],[data-amable-cta]';

/**
 * Script of the frame of an isolated call to action: tells the player the
 * height of the content and the clicks; links open in the whole window. A frame
 * follows the policy of the page around it: our pages allow it by its hash.
 */
export const VIDEO_FRAME_SCRIPT = `(function(){var d=document;function s(m){parent.postMessage({amableVideoCta:m},'*')}function h(){s(Math.ceil(d.body.getBoundingClientRect().height))}new ResizeObserver(h).observe(d.body);h();d.addEventListener('click',function(e){var t=e.target.closest&&e.target.closest('${VIDEO_CTA_CLICKABLE}');if(!t)return;if(t.href&&!t.target)t.target='_top';s('click')},true)})()`;
