import fs from 'node:fs';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { homography, project, sample, toGray, type Point } from '../src/handwriting/imageOps';
import { BASELINE, PAGE_H, PAGE_W, cellsOfPage, drawTemplatePage } from '../src/handwriting/template';

const HAND_FONT = 'TestHand';
let fontReady = false;
function handFont(): string {
  if (!fontReady) {
    fontReady = true;
    for (const f of [
      '/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    ]) {
      if (fs.existsSync(f)) {
        GlobalFonts.registerFromPath(f, HAND_FONT);
        break;
      }
    }
  }
  return HAND_FONT;
}

export interface PhotoOptions {
  /** поворот кадра в градусах (0, 90, 180, 270 плюс немного) */
  rotateDeg?: number;
  /** перспектива: насколько «сужается» верх листа, доля ширины */
  keystone?: number;
  /** пропустить клетки с этими номерами (оставить пустыми) */
  skip?: number[];
  ink?: string;
  /** тень: яркость падает к краю на эту долю */
  shadow?: number;
  outW?: number;
  outH?: number;
}

/** Заполненная «от руки» страница шаблона, «сфотографированная» под углом. PNG. */
export async function fakePhoto(page: number, o: PhotoOptions = {}): Promise<Buffer> {
  const s = 8; // px/мм исходного листа
  const sheet = createCanvas(PAGE_W * s, PAGE_H * s);
  const ctx = sheet.getContext('2d');
  drawTemplatePage(ctx, page, s);
  ctx.fillStyle = o.ink ?? '#1b2a8a';
  ctx.font = `${9 * s}px ${handFont()}`;
  cellsOfPage(page).forEach((c, i) => {
    if (o.skip?.includes(i)) return;
    ctx.fillText(c.entry.char, (c.x + 4) * s, (c.y + BASELINE) * s);
  });
  const src = toGray(ctx.getImageData(0, 0, sheet.width, sheet.height).data, sheet.width, sheet.height);

  // куда в кадре попадают углы листа
  const W = o.outW ?? 2000;
  const Hh = o.outH ?? 2600;
  const k = o.keystone ?? 0;
  const base: Point[] = [
    { x: 0.12 + k, y: 0.08 },
    { x: 0.88 - k, y: 0.08 },
    { x: 0.9, y: 0.93 },
    { x: 0.1, y: 0.93 },
  ].map((p) => ({ x: p.x * W, y: p.y * Hh }));
  const a = ((o.rotateDeg ?? 0) * Math.PI) / 180;
  const rot = base.map((p) => {
    const dx = p.x - W / 2;
    const dy = p.y - Hh / 2;
    return { x: W / 2 + dx * Math.cos(a) - dy * Math.sin(a), y: Hh / 2 + dx * Math.sin(a) + dy * Math.cos(a) };
  });
  const sheetCorners: Point[] = [
    { x: 0, y: 0 },
    { x: sheet.width, y: 0 },
    { x: sheet.width, y: sheet.height },
    { x: 0, y: sheet.height },
  ];
  const back = homography(rot, sheetCorners); // кадр → лист
  const out = createCanvas(W, Hh);
  const octx = out.getContext('2d');
  const img = octx.createImageData(W, Hh);
  const shadow = o.shadow ?? 0;
  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      const p = project(back, x, y);
      const inside = p.x >= 0 && p.y >= 0 && p.x < sheet.width && p.y < sheet.height;
      let v = inside ? sample(src, p.x, p.y) : 90; // тёмный стол вокруг
      v *= 1 - shadow * (x / W);
      const i = (y * W + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out.encode('jpeg', 88);
}
