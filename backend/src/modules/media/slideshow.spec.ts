import { spawnSync } from 'child_process';
import { FFMPEG_PATH } from '@/common/utils/ffmpeg-path';
import { renderSlideshow } from './slideshow';

/** A solid-colour PNG of the given size. */
function png(color: string, size: string): Buffer {
  return spawnSync(FFMPEG_PATH, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}`,
    '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1',
  ]).stdout;
}

/** ffmpeg's description of a file's streams and duration (from its stderr). */
function probe(video: Buffer): string {
  return spawnSync(FFMPEG_PATH, ['-hide_banner', '-i', 'pipe:0'], { input: video }).stderr.toString();
}

describe('renderSlideshow', () => {
  jest.setTimeout(120_000);

  it('makes a 9:16 H.264 video, 3 seconds per image, with an audio track', async () => {
    const video = await renderSlideshow([png('red', '1200x800'), png('blue', '600x900')]);
    const info = probe(video);
    expect(info).toMatch(/Video: h264/);
    expect(info).toMatch(/1080x1920/);
    expect(info).toMatch(/Audio: aac/);
    const [, h, m, s] = info.match(/Duration: (\d+):(\d+):([\d.]+)/) || [];
    expect(Number(h) * 3600 + Number(m) * 60 + Number(s)).toBeCloseTo(6, 0);
  });

  it('refuses an empty list', async () => {
    await expect(renderSlideshow([])).rejects.toThrow(/at least one image/);
  });
});
