import { spawn } from 'child_process';
import { FFMPEG_PATH as ffmpegPath } from '@/common/utils/ffmpeg-path';

/** Formats TikTok (and similar strict platforms) accept for photos, judged by URL. */
export function isJpegOrWebpUrl(url: string): boolean {
  return /\.(jpe?g|webp)(\?|#|$)/i.test(url);
}

/**
 * Re-encode any image ffmpeg can read (PNG, GIF, BMP, AVIF, …) as a JPEG.
 * JPEG has no transparency, so transparent areas become white instead of black.
 */
export function toJpeg(input: Buffer, { quality = 2, timeoutMs = 60_000 } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath as string,
      [
        '-hide_banner', '-loglevel', 'error',
        '-i', 'pipe:0',
        '-frames:v', '1',
        '-filter_complex', '[0:v]format=rgba,split[a][b];[a]drawbox=c=white@1:t=fill[bg];[bg][b]overlay=format=auto,format=yuvj420p',
        '-c:v', 'mjpeg', '-q:v', String(quality),
        '-f', 'image2pipe', 'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const jpeg = Buffer.concat(out);
      if (code === 0 && jpeg.length > 0) resolve(jpeg);
      else reject(new Error(`Could not convert the image to JPEG: ${err.trim() || `ffmpeg exited ${code}`}`));
    });
    child.stdin.on('error', () => undefined); // ffmpeg may close stdin early on bad input
    child.stdin.end(input);
  });
}
