import { X_HEIGHT_CHARS } from './charset';
import { cutGlyph, GLYPH_PX_PER_MM, type Glyph, type PageResult } from './extract';
import type { Gray } from './imageOps';

/**
 * Почерк с обычного фото тетради: клиент обводит буквы рамками и подписывает их,
 * мы вырезаем чернила (клетка/линейка светлее ручки и убирается), находим базовую линию
 * и приводим размер к общему масштабу профиля.
 */

/** Номера «страниц» для букв с фото (шаблон — 0..2). */
export const PHOTO_PAGE_BASE = 100;

export interface Selection {
  char: string;
  /** рамка в пикселях фото */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Буквы, которые в рукописи уходят ниже строки. */
const DESC_LOWER = 'дзруфцщgjpqy';
const DESC_UPPER = 'ДЦЩ';
const isDesc = (c: string) => DESC_LOWER.includes(c) || DESC_UPPER.includes(c);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

export function cropGray(g: Gray, s: Selection): Gray {
  const x0 = Math.max(0, Math.round(s.x));
  const y0 = Math.max(0, Math.round(s.y));
  const x1 = Math.min(g.w, Math.round(s.x + s.w));
  const y1 = Math.min(g.h, Math.round(s.y + s.h));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const data = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) data.set(g.data.subarray((y0 + y) * g.w + x0, (y0 + y) * g.w + x0 + w), y * w);
  return { w, h, data };
}

function resize(alpha: Uint8Array, w: number, h: number, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = sx - x0;
      const top = alpha[y0 * w + x0] * (1 - fx) + alpha[y0 * w + x1] * fx;
      const bot = alpha[y1 * w + x0] * (1 - fx) + alpha[y1 * w + x1] * fx;
      out[y * W + x] = Math.round(top * (1 - fy) + bot * fy);
    }
  }
  return out;
}

export interface CutLetter {
  sel: Selection;
  /** границы чернил в пикселях фото */
  left: number;
  top: number;
  w: number;
  h: number;
  alpha: Uint8Array;
}

/** Вырезает чернила из одной рамки (null — внутри нет букв). */
export function cutSelection(g: Gray, sel: Selection): CutLetter | null {
  const crop = cropGray(g, sel);
  // «пикселей на мм» для порогов мусора: в рамке обычно буква высотой ~ 4–8 мм
  const ppm = Math.max(3, Math.min(crop.w, crop.h) / 7);
  const cut = cutGlyph(crop, ppm);
  if (!cut) return null;
  return { sel, left: Math.max(0, Math.round(sel.x)) + cut.x, top: Math.max(0, Math.round(sel.y)) + cut.y, w: cut.w, h: cut.h, alpha: cut.alpha };
}

/**
 * Буквы из рамок → «страница» профиля. `targetXHeight` — высота строчных в мм, к которой
 * приводим размер (у существующего профиля — его высота, иначе 5 мм как на шаблоне).
 */
export function lettersFromPhoto(g: Gray, sels: Selection[], page: number, targetXHeight = 5): { result: PageResult; skipped: Selection[] } {
  const cuts: CutLetter[] = [];
  const skipped: Selection[] = [];
  for (const s of sels) {
    const c = cutSelection(g, s);
    if (c) cuts.push(c);
    else skipped.push(s);
  }
  // высота строчных в пикселях фото
  let xh = median(cuts.filter((c) => X_HEIGHT_CHARS.includes(c.sel.char)).map((c) => c.h));
  if (!xh) xh = median(cuts.filter((c) => c.sel.char === c.sel.char.toLowerCase() && !isDesc(c.sel.char)).map((c) => c.h));
  if (!xh) xh = median(cuts.map((c) => c.h)) / 1.4 || 1;

  // базовая линия: у букв без «хвоста» — низ; у букв с хвостом — по соседям на той же строке
  const plain = cuts.filter((c) => !isDesc(c.sel.char));
  const baselineOf = (c: CutLetter): number => {
    if (!isDesc(c.sel.char)) return c.top + c.h;
    const bottom = c.top + c.h;
    const near = plain.filter((p) => {
      const pb = p.top + p.h;
      return pb > c.top + 0.3 * xh && pb < bottom && Math.abs(p.left - c.left) < 25 * xh;
    });
    if (near.length) return median(near.map((p) => p.top + p.h));
    if (DESC_UPPER.includes(c.sel.char)) return bottom - 0.3 * xh;
    if (c.sel.char === 'ф') return bottom - 0.45 * xh;
    return Math.min(bottom - 0.2 * xh, c.top + xh);
  };

  const scale = (targetXHeight * GLYPH_PX_PER_MM) / xh; // пиксели фото → пиксели профиля
  const counts = new Map<string, number>();
  const glyphs: Glyph[] = cuts.map((c) => {
    const W = Math.max(1, Math.round(c.w * scale));
    const H = Math.max(1, Math.round(c.h * scale));
    const variant = counts.get(c.sel.char) ?? 0;
    counts.set(c.sel.char, variant + 1);
    return {
      char: c.sel.char,
      variant,
      w: W,
      h: H,
      top: ((c.top - baselineOf(c)) * scale) / GLYPH_PX_PER_MM,
      alpha: resize(c.alpha, c.w, c.h, W, H),
    };
  });
  return { result: { page, glyphs, empty: [] }, skipped };
}
