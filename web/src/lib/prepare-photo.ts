import type { PreparedPhoto } from '../data/types.ts';
import { newId } from './id.ts';

const FULL = 2560;
const THUMB = 720;

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; done: () => void }> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, done: () => bitmap.close() };
  } catch {
    // Safari can show some formats, HEIC among them, that it will not turn into a bitmap directly.
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
  }
}

function toJpeg(source: CanvasImageSource, w: number, h: number, longest: number, quality: number) {
  const scale = Math.min(1, longest / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { width, height } = canvas;
  return new Promise<{ blob: Blob; width: number; height: number }>((resolve, reject) =>
    canvas.toBlob((blob) => {
      canvas.width = canvas.height = 0; // Frees the memory at once on iPhones.
      if (blob) resolve({ blob, width, height });
      else reject(new Error('encode'));
    }, 'image/jpeg', quality),
  );
}

/**
 * Shrinks a photo on the phone before it is sent. Uploads finish faster on busy venue Wi-Fi, and
 * redrawing the picture drops hidden details such as where it was taken.
 */
export async function preparePhoto(file: Blob): Promise<PreparedPhoto> {
  const image = await decode(file);
  try {
    const full = await toJpeg(image.source, image.width, image.height, FULL, 0.86);
    const thumb = await toJpeg(image.source, image.width, image.height, THUMB, 0.78);
    return { clientId: newId(), full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
  } finally {
    image.done();
  }
}
