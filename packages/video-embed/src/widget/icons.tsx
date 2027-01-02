/** Icons of the player, drawn on a 24 pixel grid. */
const PATHS = {
  play: 'M7 4.6v14.8c0 .8.9 1.3 1.6.8l11-7.4c.6-.4.6-1.2 0-1.6l-11-7.4C7.9 3.3 7 3.8 7 4.6Z',
  pause: 'M7 4h3.5v16H7zM13.5 4H17v16h-3.5z',
  replay: 'M12 5V1.8L7.2 6 12 10.2V7a5.5 5.5 0 1 1-5.5 5.5h-2A7.5 7.5 0 1 0 12 5Z',
  sound:
    'M4 9v6h4l5 4V5L8 9H4Zm11.5-1.3v8.6a4.8 4.8 0 0 0 0-8.6Zm0-3.6v2a7 7 0 0 1 0 11.8v2a9 9 0 0 0 0-15.8Z',
  silent:
    'M4 9v6h4l5 4V5L8 9H4Zm17.4 1.4L20 9l-2 2-2-2-1.4 1.4 2 2-2 2L16 15.8l2-2 2 2 1.4-1.4-2-2 2-2Z',
  rewind:
    'M11.5 6.3v11.4c0 .7-.8 1.1-1.3.7L3 12.7a.9.9 0 0 1 0-1.4l7.2-5.7c.5-.4 1.3 0 1.3.7Zm9.5 0v11.4c0 .7-.8 1.1-1.3.7l-7.2-5.7a.9.9 0 0 1 0-1.4l7.2-5.7c.5-.4 1.3 0 1.3.7Z',
  full: 'M4 9V4h5v2H6v3H4Zm11-5h5v5h-2V6h-3V4ZM6 15v3h3v2H4v-5h2Zm12 3v-3h2v5h-5v-2h3Z',
  small: 'M7 4h2v5H4V7h3V4Zm8 0h2v3h3v2h-5V4ZM4 15h5v5H7v-3H4v-2Zm11 0h5v2h-3v3h-2v-5Z',
  captions:
    'M4 5h16a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 4 5Zm1.5 8.5v2h6v-2h-6Zm8 0v2h5v-2h-5Z',
  chapters:
    'M4 5h3v3H4V5Zm5 .5h11v2H9v-2ZM4 10.5h3v3H4v-3Zm5 .5h11v2H9v-2ZM4 16h3v3H4v-3Zm5 .5h11v2H9v-2Z',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { name: IconName }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);
