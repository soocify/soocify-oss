/**
 * The ffmpeg binary to run.
 *
 * `import ffmpegPath from 'ffmpeg-static'` compiles to `require(...).default`
 * here (no esModuleInterop), which is undefined: ffmpeg-static exports the path
 * string itself. So it is resolved by hand. FFMPEG_PATH overrides it, and a
 * system `ffmpeg` is the last resort.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bundled: unknown = require('ffmpeg-static');

export const FFMPEG_PATH: string =
  process.env.FFMPEG_PATH ||
  (typeof bundled === 'string' ? bundled : (bundled as { default?: string } | null)?.default) ||
  'ffmpeg';
