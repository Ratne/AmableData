/**
 * @amable/portal — student portal of the courses module: edge ↔ core
 * contract, API answer types, page routes, student-facing strings, signed
 * video URLs and the HLS serving helpers. The portal app (preact) lives in
 * `src/app` and ships prebuilt through `@amable/portal/bundle`.
 */

export * from './gateway';
export * from './types';
export * from './routes';
export * from './strings';
export * from './video';
export * from './hls';
