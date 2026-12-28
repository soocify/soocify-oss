import { TextLayer, drawLayers } from './overlays';

/**
 * Render a cropped, rotated, filtered image to a File.
 *
 * All of this happens on the local file before upload, so an edit costs nothing
 * server-side and abandoning the dialog leaves nothing behind.
 */

export interface PixelCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageAdjustments {
  brightness: number; // 100 = unchanged
  contrast: number;
  saturation: number;
}

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
};

import { lookFor } from './looks';

export function adjustmentsToFilter(adjustments: ImageAdjustments): string {
  return [
    `brightness(${adjustments.brightness}%)`,
    `contrast(${adjustments.contrast}%)`,
    `saturate(${adjustments.saturation}%)`,
  ].join(' ');
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener('load', () => resolve(image));
    image.addEventListener('error', () => reject(new Error('Could not read that image.')));
    image.src = url;
  });
}

export async function renderCroppedImage(
  src: string,
  crop: PixelCrop,
  rotation: number,
  adjustments: ImageAdjustments,
  fileName: string,
  layers: TextLayer[] = [],
  look = 'none',
): Promise<File> {
  const image = await loadImage(src);

  // Rotate on a canvas large enough to hold the turned image, then take the crop
  // out of it — cropping first would cut against the wrong axes.
  const radians = (rotation * Math.PI) / 180;
  const sin = Math.abs(Math.sin(radians));
  const cos = Math.abs(Math.cos(radians));
  const boxWidth = image.width * cos + image.height * sin;
  const boxHeight = image.width * sin + image.height * cos;

  const rotated = document.createElement('canvas');
  rotated.width = boxWidth;
  rotated.height = boxHeight;
  const rotatedCtx = rotated.getContext('2d');
  if (!rotatedCtx) throw new Error('Canvas is unavailable in this browser.');

  // Named grade first, then the sliders on top — the same order the preview and
  // the video export use.
  const grade = lookFor(look).css;
  rotatedCtx.filter =
    grade === 'none' ? adjustmentsToFilter(adjustments) : `${grade} ${adjustmentsToFilter(adjustments)}`;
  rotatedCtx.translate(boxWidth / 2, boxHeight / 2);
  rotatedCtx.rotate(radians);
  rotatedCtx.drawImage(image, -image.width / 2, -image.height / 2);

  const output = document.createElement('canvas');
  output.width = Math.max(1, Math.round(crop.width));
  output.height = Math.max(1, Math.round(crop.height));
  const ctx = output.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable in this browser.');

  ctx.drawImage(
    rotated,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    crop.width,
    crop.height,
  );

  // Layers go on last, so the adjustment filter and rotation never touch the text.
  if (layers.length) {
    ctx.filter = 'none';
    drawLayers(ctx, layers, output.width, output.height);
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    // JPEG at 0.92: platforms recompress anyway, and PNG screenshots of photos
    // are needlessly large.
    output.toBlob(resolve, 'image/jpeg', 0.92),
  );
  if (!blob) throw new Error('Could not export the edited image.');

  const name = fileName.replace(/\.[^.]+$/, '') + '-edited.jpg';
  return new File([blob], name, { type: 'image/jpeg' });
}
