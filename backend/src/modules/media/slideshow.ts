import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FFMPEG_PATH } from '@/common/utils/ffmpeg-path';

export const SLIDESHOW_SECONDS_PER_IMAGE = 3;
export const SLIDESHOW_MAX_IMAGES = 35;

const W = 1080;
const H = 1920;
const FPS = 30;

/**
 * A plain 9:16 slideshow of the given images: each one whole, centred over a
 * blurred fill of itself, for `secondsEach` seconds, with a silent audio track
 * (the platform adds the chosen music). No text, no transitions: it is the
 * photos, made into something a video-only feature (such as a chosen TikTok
 * Commercial Music track) can be attached to.
 */
export async function renderSlideshow(
  images: Buffer[],
  { secondsEach = SLIDESHOW_SECONDS_PER_IMAGE, timeoutMs = 5 * 60_000 } = {},
): Promise<Buffer> {
  if (images.length === 0) throw new Error('A slideshow needs at least one image.');
  const slides = images.slice(0, SLIDESHOW_MAX_IMAGES);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'slideshow-'));

  try {
    const inputs: string[] = [];
    for (let i = 0; i < slides.length; i++) {
      const file = path.join(dir, `${i}.img`);
      await fs.promises.writeFile(file, slides[i]);
      inputs.push('-loop', '1', '-framerate', String(FPS), '-t', String(secondsEach), '-i', file);
    }
    const total = slides.length * secondsEach;
    inputs.push('-f', 'lavfi', '-t', String(total), '-i', 'anullsrc=r=44100:cl=stereo');

    const chains = slides.map(
      (_, i) =>
        `[${i}:v]format=rgba,split[s${i}a][s${i}b];` +
        `[s${i}a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=30:2[bg${i}];` +
        `[s${i}b]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg${i}];` +
        `[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=${FPS},format=yuv420p[v${i}]`,
    );
    const concat = `${slides.map((_, i) => `[v${i}]`).join('')}concat=n=${slides.length}:v=1:a=0[out]`;
    const output = path.join(dir, 'slideshow.mp4');

    await run(
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        ...inputs,
        '-filter_complex', [...chains, concat].join(';'),
        '-map', '[out]', '-map', `${slides.length}:a`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k',
        '-t', String(total), '-movflags', '+faststart',
        output,
      ],
      timeoutMs,
    );
    return await fs.promises.readFile(output);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

function run(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_PATH, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Could not build the slideshow video: ${err.trim().slice(-300) || `ffmpeg exited ${code}`}`));
    });
  });
}
