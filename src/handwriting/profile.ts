import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { REQUIRED_PAGES, TEMPLATE_PAGES, X_HEIGHT_CHARS } from './charset';
import { GLYPH_PX_PER_MM, type Glyph, type PageResult } from './extract';

/** Почерк клиента в том виде, в каком он хранится на диске (JSON). */
export interface StoredGlyph {
  /** страница шаблона, с которой взята буква */
  page: number;
  char: string;
  variant: number;
  w: number;
  h: number;
  top: number;
  /** PNG: чёрный цвет + прозрачность */
  png: string;
}

export interface HandProfileData {
  version: 1;
  pxPerMm: number;
  /** высота строчных букв на шаблоне, мм */
  xHeight: number;
  glyphs: StoredGlyph[];
  /** символы шаблона, которые клиент не заполнил ни разу (с обязательных и загруженных страниц) */
  missing: string[];
  /** номера загруженных страниц шаблона (0-based) */
  pages: number[];
}

export async function glyphToPng(g: Glyph): Promise<string> {
  const c = createCanvas(g.w, g.h);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(g.w, g.h);
  for (let i = 0; i < g.alpha.length; i++) img.data[i * 4 + 3] = g.alpha[i];
  ctx.putImageData(img, 0, 0);
  return (await c.encode('png')).toString('base64');
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

/**
 * Собирает профиль из распознанных страниц. С `base` — дополняет существующий почерк:
 * заново загруженная страница заменяет прежнюю, остальные остаются.
 */
export async function buildProfile(pages: PageResult[], base?: HandProfileData): Promise<HandProfileData> {
  const byPage = new Map<number, PageResult>();
  for (const p of pages) byPage.set(p.page, p);
  const glyphs: StoredGlyph[] = (base?.glyphs ?? []).filter((g) => !byPage.has(g.page));
  for (const p of byPage.values()) {
    for (const g of p.glyphs) glyphs.push({ page: p.page, char: g.char, variant: g.variant, w: g.w, h: g.h, top: g.top, png: await glyphToPng(g) });
  }
  const pageNums = [...new Set([...(base?.pages ?? []), ...byPage.keys()])].sort((a, b) => a - b);
  const have = new Set(glyphs.map((g) => g.char));
  const expected = TEMPLATE_PAGES.filter((_, i) => i < REQUIRED_PAGES || pageNums.includes(i)).flat();
  const missing = [...new Set(expected.map((e) => e.char))].filter((c) => !have.has(c));
  const xs = glyphs.filter((g) => X_HEIGHT_CHARS.includes(g.char)).map((g) => g.h / GLYPH_PX_PER_MM);
  const xHeight = median(xs) || 5;
  return { version: 1, pxPerMm: GLYPH_PX_PER_MM, xHeight, glyphs, missing, pages: pageNums };
}

/** Буквы, загруженные в память для рисования. */
export interface LoadedGlyph extends StoredGlyph {
  image: Image;
}

export interface LoadedProfile {
  data: HandProfileData;
  byChar: Map<string, LoadedGlyph[]>;
}

export async function loadProfile(data: HandProfileData): Promise<LoadedProfile> {
  const byChar = new Map<string, LoadedGlyph[]>();
  for (const g of data.glyphs) {
    const image = await loadImage(Buffer.from(g.png, 'base64'));
    const list = byChar.get(g.char) ?? [];
    list.push({ ...g, image });
    byChar.set(g.char, list);
  }
  return { data, byChar };
}
