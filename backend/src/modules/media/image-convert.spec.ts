import { spawnSync } from 'child_process';
import { FFMPEG_PATH as ffmpegPath } from '@/common/utils/ffmpeg-path';
import { isJpegOrWebpUrl, toJpeg } from './image-convert';

/** A 64x48 PNG that is fully transparent on the left half and red on the right. */
function transparentPng(): Buffer {
  const result = spawnSync(ffmpegPath as string, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red@0.0:s=32x48,format=rgba',
    '-f', 'lavfi', '-i', 'color=c=red:s=32x48,format=rgba',
    '-filter_complex', '[0][1]hstack=inputs=2',
    '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1',
  ]);
  return result.stdout;
}

/** RGB of one pixel of a JPEG, decoded by ffmpeg. */
function pixel(jpeg: Buffer, x: number, y: number): number[] {
  const result = spawnSync(
    ffmpegPath as string,
    ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { input: jpeg },
  );
  return [...result.stdout];
}

describe('image-convert', () => {
  it('knows which URLs TikTok accepts as they are', () => {
    expect(isJpegOrWebpUrl('https://x.com/a.jpg')).toBe(true);
    expect(isJpegOrWebpUrl('https://x.com/a.JPEG?v=1')).toBe(true);
    expect(isJpegOrWebpUrl('https://x.com/a.webp#f')).toBe(true);
    expect(isJpegOrWebpUrl('https://global.soocify.com/images/2d38.png')).toBe(false);
    expect(isJpegOrWebpUrl('https://x.com/a')).toBe(false);
  });

  it('turns a transparent PNG into a JPEG with a white background', async () => {
    const jpeg = await toJpeg(transparentPng());
    expect(jpeg.subarray(0, 3).toString('hex')).toBe('ffd8ff'); // JPEG signature
    const [r, g, b] = pixel(jpeg, 4, 24); // transparent half
    expect(Math.min(r, g, b)).toBeGreaterThan(235);
    const [r2, g2, b2] = pixel(jpeg, 60, 24); // red half
    expect(r2).toBeGreaterThan(200);
    expect(Math.max(g2, b2)).toBeLessThan(60);
  });

  it('rejects something that is not an image', async () => {
    await expect(toJpeg(Buffer.from('not an image'))).rejects.toThrow(/Could not convert/);
  });
});
