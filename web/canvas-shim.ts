// Браузерная замена @napi-rs/canvas: тот же интерфейс поверх <canvas> и createImageBitmap.
import { Buffer } from 'buffer';

type WebCanvas = HTMLCanvasElement & { encode(type: 'png' | 'jpeg', quality?: number): Promise<Buffer> };

export function createCanvas(w: number, h: number): WebCanvas {
  const c = document.createElement('canvas') as WebCanvas;
  c.width = w;
  c.height = h;
  c.encode = (type, quality) =>
    new Promise((resolve, reject) =>
      c.toBlob(
        (blob) => (blob ? blob.arrayBuffer().then((ab) => resolve(Buffer.from(ab)), reject) : reject(new Error('encode failed'))),
        type === 'png' ? 'image/png' : 'image/jpeg',
        quality === undefined ? undefined : quality / 100,
      ),
    );
  return c;
}

export async function loadImage(src: Uint8Array | ArrayBuffer | Blob): Promise<ImageBitmap> {
  const blob = src instanceof Blob ? src : new Blob([src as BlobPart]);
  return createImageBitmap(blob);
}

export const GlobalFonts = { registerFromPath: (_file: string, _name: string) => true };
export type Canvas = WebCanvas;
export type Image = ImageBitmap;
export type SKRSContext2D = CanvasRenderingContext2D;
