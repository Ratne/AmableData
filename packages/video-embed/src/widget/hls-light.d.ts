// The light build of the player (no in-manifest subtitles, alternate audio or
// DRM: captions and chapters come from the settings of the video) ships no
// declaration file of its own; its API is the one of the full build.
declare module 'hls.js/light' {
  import Hls from 'hls.js';
  export default Hls;
}
