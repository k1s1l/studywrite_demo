import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { TemplateEntry } from './charset';
import {
  adaptiveDark,
  components,
  homography,
  percentile,
  toGray,
  warpRegion,
  type Gray,
  type Homography,
  type Point,
} from './imageOps';
import { CODE_SIZE, CODE_XS, CODE_Y, MARKERS, cellsOfPage, decodePageCode } from './template';

/** Разрешение, в котором храним буквы. */
export const GLYPH_PX_PER_MM = 10;
const MAX_SIDE = 3000;
const INSET = 0.9; // мм: отступ от рамки клетки, чтобы не захватить её линии

export class TemplateReadError extends Error {}

const NOT_TEMPLATE =
  'Не знайдено 4 чорні квадрати по кутах. Підходить лише фото заповненого шаблону з кроку 1 (не будь-який рукопис): ' +
  'роздрукуйте шаблон, впишіть літери ручкою і сфотографуйте весь аркуш, щоб усі 4 кути були в кадрі.';

export interface Glyph {
  char: string;
  variant: number;
  /** размер вырезанной буквы в пикселях (GLYPH_PX_PER_MM) */
  w: number;
  h: number;
  /** верх буквы относительно базовой линии, мм (отрицательное — выше линии) */
  top: number;
  /** прозрачность 0..255, w*h */
  alpha: Uint8Array;
}

export interface PageResult {
  page: number;
  glyphs: Glyph[];
  empty: TemplateEntry[];
}

export async function decodePhoto(buf: Buffer): Promise<Gray> {
  let img;
  try {
    img = await loadImage(buf);
  } catch {
    throw new TemplateReadError('Не вдалося відкрити зображення. Підходять JPG, PNG або WEBP.');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  if (Math.min(w, h) < 600) throw new TemplateReadError('Фото замале. Потрібно щонайменше 600 пікселів по короткій стороні.');
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return toGray(ctx.getImageData(0, 0, w, h).data, w, h);
}

interface Marker extends Point {
  solid: boolean;
  size: number;
}

/** Находит 4 угловые метки. Возвращает их в порядке tl, tr, br, bl шаблона. */
export function findMarkers(g: Gray): Marker[] {
  const minSide = Math.min(g.w, g.h);
  const dark = adaptiveDark(g, Math.round(minSide / 6));
  const { list, labels } = components(dark, g.w, g.h);
  const cands: Marker[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    const minMark = Math.max(6, minSide * 0.008); // мелкий лист на большом скриншоте
    if (bw < minMark || bh < minMark || bw > minSide * 0.12 || bh > minSide * 0.12) continue;
    const aspect = bw / bh;
    if (aspect < 0.4 || aspect > 2.5) continue; // сильный ракурс сплющивает квадрат
    const fill = c.area / (bw * bh);
    if (fill < 0.45) continue;
    // сплошная или с белым центром: смотрим середину
    const cx = Math.round(c.cx);
    const cy = Math.round(c.cy);
    const centerOwn = labels[cy * g.w + cx] === i + 1;
    cands.push({ x: c.cx, y: c.cy, solid: centerOwn, size: Math.sqrt(c.area) });
  }
  if (cands.length < 4) throw new TemplateReadError(NOT_TEMPLATE);

  // метки — самые крупные из похожих на квадрат (квадратики кода страницы заметно меньше)
  const bySize = [...cands].sort((a, b) => b.size - a.size);
  const ref = bySize[3].size;
  const big = cands.filter((m) => m.size >= ref * 0.75);
  // крайние кандидаты по четырём диагоналям кадра
  const pick = (score: (m: Marker) => number) => big.reduce((a, b) => (score(b) > score(a) ? b : a));
  const corners = [
    pick((m) => -(m.x + m.y)),
    pick((m) => m.x - m.y),
    pick((m) => m.x + m.y),
    pick((m) => -(m.x - m.y)),
  ];
  if (new Set(corners).size !== 4) throw new TemplateReadError('Не вдалося розпізнати кути аркуша. Сфотографуйте його рівніше, згори.');
  const sizes = corners.map((m) => m.size);
  if (Math.max(...sizes) / Math.min(...sizes) > 2.5) throw new TemplateReadError('Кути аркуша розпізнано невпевнено. Сфотографуйте при рівному освітленні, без тіні.');
  const solidIdx = corners.findIndex((m) => m.solid);
  if (solidIdx < 0 || corners.filter((m) => m.solid).length !== 1) {
    throw new TemplateReadError('Не вдалося визначити верх аркуша. Перевірте, що це шаблон StudyWrite і він видний повністю.');
  }
  // по часовой стрелке от сплошной метки = tl, tr, br, bl
  return [0, 1, 2, 3].map((k) => corners[(solidIdx + k) % 4]);
}

function readPageNumber(g: Gray, H: Homography): number {
  const paper = warpRegion(g, H, 30, 11, 40, 8, 4);
  const paperLevel = percentile(paper.data, 0.6);
  const bits = CODE_XS.map((x) => {
    const r = warpRegion(g, H, x + 1, CODE_Y + 1, CODE_SIZE - 2, CODE_SIZE - 2, 4);
    let sum = 0;
    for (const v of r.data) sum += v;
    return sum / r.data.length < paperLevel * 0.6;
  });
  const page = decodePageCode(bits);
  if (page === null) throw new TemplateReadError('Не вдалося прочитати номер сторінки шаблону. Сфотографуйте аркуш повністю й чіткіше.');
  return page;
}

/** Из вырезанного окна клетки получает маску чернил без рамок, пунктира и пылинок. */
export function cutGlyph(box: Gray, pxPerMm: number): { alpha: Uint8Array; x: number; y: number; w: number; h: number } | null {
  const bg = Math.max(60, percentile(box.data, 0.9));
  const n = box.w * box.h;
  const a = new Uint8Array(n);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, Math.min(1, (bg * 0.72 - box.data[i]) / (bg * 0.32)));
    a[i] = Math.round(v * 255);
    mask[i] = v > 0.35 ? 1 : 0;
  }
  const { list, labels } = components(mask, box.w, box.h);
  const minArea = 0.2 * pxPerMm * pxPerMm;
  const thin = 0.8 * pxPerMm;
  const keep = new Uint8Array(list.length + 1);
  let minX = box.w;
  let minY = box.h;
  let maxX = -1;
  let maxY = -1;
  list.forEach((c, i) => {
    if (c.area < minArea) return;
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    const touches = c.minX === 0 || c.minY === 0 || c.maxX === box.w - 1 || c.maxY === box.h - 1;
    if (touches && (bw < thin || bh < thin)) return; // остаток линии рамки
    keep[i + 1] = 1;
    minX = Math.min(minX, c.minX);
    minY = Math.min(minY, c.minY);
    maxX = Math.max(maxX, c.maxX);
    maxY = Math.max(maxY, c.maxY);
  });
  if (maxX < 0) return null;
  const pad = 2;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(box.w - 1, maxX + pad);
  maxY = Math.min(box.h - 1, maxY + pad);
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const alpha = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (minY + y) * box.w + minX + x;
      // мягкий край оставляем, если рядом есть «наш» штрих; чужие области — убираем
      const lab = labels[p];
      if (lab && !keep[lab]) continue;
      alpha[y * w + x] = a[p];
    }
  }
  return { alpha, x: minX, y: minY, w, h };
}

/** Распознаёт одну сфотографированную страницу шаблона. */
export function readTemplatePage(g: Gray): PageResult {
  const m = findMarkers(g);
  const H = homography(
    [MARKERS.tl, MARKERS.tr, MARKERS.br, MARKERS.bl],
    m.map((p) => ({ x: p.x, y: p.y })),
  );
  const page = readPageNumber(g, H);
  const glyphs: Glyph[] = [];
  const empty: TemplateEntry[] = [];
  for (const cell of cellsOfPage(page)) {
    const bx = cell.x + INSET;
    const by = cell.y + INSET;
    const box = warpRegion(g, H, bx, by, cell.w - 2 * INSET, cell.h - 2 * INSET, GLYPH_PX_PER_MM);
    const cut = cutGlyph(box, GLYPH_PX_PER_MM);
    if (!cut) {
      empty.push(cell.entry);
      continue;
    }
    glyphs.push({
      char: cell.entry.char,
      variant: cell.entry.variant,
      w: cut.w,
      h: cut.h,
      top: by + cut.y / GLYPH_PX_PER_MM - cell.baselineY,
      alpha: cut.alpha,
    });
  }
  if (glyphs.length === 0) {
    throw new TemplateReadError(`Шаблон (сторінка ${page + 1}) порожній: впишіть у клітинки літери ручкою, потім сфотографуйте.`);
  }
  return { page, glyphs, empty };
}
