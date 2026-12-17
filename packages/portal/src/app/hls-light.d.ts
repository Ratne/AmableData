// The light build of the player (no in-manifest subtitles, alternate audio or
// DRM: the portal loads subtitles and chapters as `<track>` files) ships no
// declaration file of its own; its API is the one of the full build.
declare module 'hls.js/light' {
  import Hls from 'hls.js';
  export default Hls;
}
