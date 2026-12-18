import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { LOOKALIKE, normalizeText } from './charset';
import { ensureFonts, LABEL_FONT } from './fonts';
import type { LoadedGlyph, LoadedProfile } from './profile';

export type Paper = 'squares' | 'lines' | 'blank';
export type PageFormat = 'a4' | 'notebook';
export type Ink = 'blue' | 'black' | 'violet';

export const INK_COLORS: Record<Ink, string> = { blue: '#1d3a9e', black: '#1e1e24', violet: '#4b2a8c' };
export const PAGE_SIZES: Record<PageFormat, { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  notebook: { w: 165, h: 205 }, // шкільний зошит
};

export interface RenderOptions {
  paper: Paper;
  format: PageFormat;
  ink: Ink;
  /** высота строчных букв, мм */
  letterSize: number;
  /** 0 — ровно, 1 — небрежно */
  messiness: number;
  /** зерно случайности: одинаковое зерно → одинаковый результат */
  seed: number;
  maxPages: number;
}

export const DEFAULT_RENDER: RenderOptions = {
  paper: 'squares',
  format: 'a4',
  ink: 'blue',
  letterSize: 3,
  messiness: 0.5,
  seed: 1,
  maxPages: 20,
};

const PX_PER_MM = 10; // ≈254 dpi
const CELL = 5; // клетка, мм
const LINE_GAP = 8; // линейка, мм
const MARGIN_RIGHT = 20; // поля справа (красная линия), мм

export interface RenderResult {
  pages: Canvas[];
  /** символы текста, которых нет в почерке (пропущены) */
  missing: string[];
  /** текст не поместился в maxPages */
  truncated: boolean;
}

/** Детерминированный генератор случайных чисел (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Placed {
  glyph: LoadedGlyph;
  /** ширина и сдвиг до следующей буквы, мм */
  w: number;
  advance: number;
  scale: number;
  rot: number;
  dy: number;
  opacity: number;
}

function lineGeometry(o: RenderOptions, pageH: number) {
  const spacing = o.paper === 'lines' ? LINE_GAP : 2 * CELL;
  // базовые линии совпадают с линиями сетки/линейки
  const gridOffset = (pageH % CELL) / 2;
  const first = o.paper === 'lines' ? 20 : gridOffset + 4 * CELL;
  return { spacing, first, gridOffset };
}

function drawPaper(ctx: SKRSContext2D, o: RenderOptions, W: number, H: number): void {
  const s = PX_PER_MM;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W * s, H * s);
  if (o.paper === 'blank') return;
  const { gridOffset, first } = lineGeometry(o, H);
  ctx.strokeStyle = '#9fbcd8';
  ctx.lineWidth = 0.15 * s;
  ctx.beginPath();
  if (o.paper === 'squares') {
    for (let y = gridOffset; y <= H; y += CELL) {
      ctx.moveTo(0, y * s);
      ctx.lineTo(W * s, y * s);
    }
    for (let x = (W % CELL) / 2; x <= W; x += CELL) {
      ctx.moveTo(x * s, 0);
      ctx.lineTo(x * s, H * s);
    }
  } else {
    for (let y = first; y <= H - 5; y += LINE_GAP) {
      ctx.moveTo(0, y * s);
      ctx.lineTo(W * s, y * s);
    }
  }
  ctx.stroke();
  // поля
  ctx.strokeStyle = '#e0637a';
  ctx.lineWidth = 0.25 * s;
  ctx.beginPath();
  ctx.moveTo((W - MARGIN_RIGHT) * s, 0);
  ctx.lineTo((W - MARGIN_RIGHT) * s, H * s);
  ctx.stroke();
}

/** Подбирает букву: нужный вариант без повтора подряд; заглавной нет — увеличенная строчная. */
function chooseGlyph(p: LoadedProfile, ch: string, last: Map<string, number>, rand: () => number): { g: LoadedGlyph; scale: number } | null {
  let list = p.byChar.get(ch);
  let scale = 1;
  if (!list?.length && LOOKALIKE[ch]) list = p.byChar.get(LOOKALIKE[ch]);
  if (!list?.length) {
    const lower = ch.toLowerCase();
    if (lower !== ch) {
      list = p.byChar.get(lower);
      scale = 1.35;
    }
  }
  if (!list?.length) return null;
  let i = Math.floor(rand() * list.length);
  if (list.length > 1 && last.get(ch) === i) i = (i + 1) % list.length;
  last.set(ch, i);
  return { g: list[i], scale };
}

const tinted = new WeakMap<Image, Map<string, Canvas>>();
function tint(img: Image, color: string): Canvas {
  let byColor = tinted.get(img);
  if (!byColor) {
    byColor = new Map();
    tinted.set(img, byColor);
  }
  let c = byColor.get(color);
  if (!c) {
    c = createCanvas(img.width, img.height);
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = color;
    x.fillRect(0, 0, img.width, img.height);
    byColor.set(color, c);
  }
  return c;
}

/** Пишет текст почерком клиента. */
export function renderText(profile: LoadedProfile, text: string, opts: Partial<RenderOptions> = {}): RenderResult {
  const o: RenderOptions = { ...DEFAULT_RENDER, ...opts };
  const m = Math.max(0, Math.min(1, o.messiness));
  const rand = rng(o.seed);
  const jitter = (amp: number) => (rand() * 2 - 1) * amp;
  const { w: W, h: H } = PAGE_SIZES[o.format];
  const xh = o.letterSize;
  const k = xh / profile.data.xHeight; // мм листа на мм шаблона
  const pxToMm = 1 / profile.data.pxPerMm;
  const missing = new Set<string>();
  const last = new Map<string, number>();

  const left = 8;
  const right = W - MARGIN_RIGHT - 3;
  const { spacing, first } = lineGeometry(o, H);
  const bottom = H - 10;
  const letterGap = 0.05 * xh;
  const wordGap = 1.0 * xh;

  // слова → буквы с заранее выбранными вариантами (чтобы ширина при переносе совпала с рисунком)
  const paragraphs = normalizeText(text).split('\n');
  type Word = Placed[];
  const plan = (word: string): Word =>
    [...word].flatMap((ch) => {
      // знак умножения «·» — та же точка, только на середине строчной буквы
      const raised = ch === '·' || ch === '⋅';
      const c = chooseGlyph(profile, raised ? '.' : ch, last, rand);
      if (!c) {
        missing.add(ch);
        return [];
      }
      const scale = c.scale * (1 + jitter(0.05 * m));
      const w = c.g.w * pxToMm * k * scale;
      return [{ glyph: c.g, w, advance: w + letterGap * (1 + jitter(0.5 * m)), scale, rot: jitter(2.2 * m), dy: jitter(0.22 * m) - (raised ? xh * 0.45 : 0), opacity: 0.86 + rand() * 0.12 }];
    });
  const widthOf = (w: Word) => w.reduce((s, g) => s + g.advance, 0);

  const pages: Canvas[] = [];
  const inks: Canvas[] = [];
  let ctx: SKRSContext2D | null = null;
  let lineIdx = 0;
  let truncated = false;
  const lineState = { x: left, baseline: 0, slope: 0, wave: 0, phase: 0 };

  const newPage = (): boolean => {
    if (pages.length >= o.maxPages) {
      truncated = true;
      return false;
    }
    const c = createCanvas(Math.round(W * PX_PER_MM), Math.round(H * PX_PER_MM));
    drawPaper(c.getContext('2d'), o, W, H);
    pages.push(c);
    // чернила рисуем отдельным слоем: потом добавим неровность нажима и наложим на бумагу
    const ink = createCanvas(c.width, c.height);
    ctx = ink.getContext('2d');
    inks.push(ink);
    lineIdx = 0;
    return true;
  };
  const newLine = (indent: number): boolean => {
    let baseline = first + lineIdx * spacing;
    if (!ctx || baseline > bottom) {
      if (!newPage()) return false;
      baseline = first;
    }
    lineIdx++;
    Object.assign(lineState, {
      x: left + indent + jitter(1.2 * m),
      baseline,
      slope: jitter(0.012 * m),
      wave: 0.35 * m,
      phase: rand() * Math.PI * 2,
    });
    return true;
  };

  const ink = INK_COLORS[o.ink];
  const draw = (word: Word) => {
    const c = ctx!;
    for (const g of word) {
      const dx = lineState.x - left;
      const by = lineState.baseline + lineState.slope * dx + Math.sin(dx / 35 + lineState.phase) * lineState.wave + g.dy;
      const s = PX_PER_MM;
      const gh = g.glyph.h * pxToMm * k * g.scale;
      const top = g.glyph.top * k * g.scale;
      c.save();
      c.globalAlpha = g.opacity;
      c.translate((lineState.x + g.w / 2) * s, by * s);
      c.rotate((g.rot * Math.PI) / 180);
      c.drawImage(tint(g.glyph.image, ink), (-g.w / 2) * s, top * s, g.w * s, gh * s);
      c.restore();
      lineState.x += g.advance;
    }
  };

  outer: for (const para of paragraphs) {
    const words = para.split(/ +/).filter((w) => w.length > 0);
    if (!newLine(words.length ? 1.6 * xh : 0)) break;
    let firstInLine = true;
    for (const raw of words) {
      let word = plan(raw);
      while (word.length) {
        const width = widthOf(word);
        const gap = firstInLine ? 0 : wordGap * (1 + jitter(0.25 * m));
        if (lineState.x + gap + width <= right) {
          lineState.x += gap;
          draw(word);
          firstInLine = false;
          break;
        }
        if (!firstInLine) {
          if (!newLine(0)) break outer;
          firstInLine = true;
          continue;
        }
        // слово длиннее строки — режем по буквам
        let fit = 0;
        let acc = 0;
        while (fit < word.length && lineState.x + acc + word[fit].advance <= right) acc += word[fit++].advance;
        fit = Math.max(1, fit);
        draw(word.slice(0, fit));
        word = word.slice(fit);
        if (word.length && !newLine(0)) break outer;
      }
    }
  }
  if (!pages.length) newPage();
  const tile = inkNoiseTile(rand);
  pages.forEach((page, i) => {
    texturizeInk(inks[i], tile);
    const pc = page.getContext('2d');
    pc.globalCompositeOperation = 'multiply';
    pc.drawImage(inks[i], 0, 0);
    pc.globalCompositeOperation = 'source-over';
  });
  return { pages, missing: [...missing], truncated };
}

const TILE = 256;
/** Плавный шум 256×256 (повторяется по листу) — неровный нажим шариковой ручки. */
function inkNoiseTile(rand: () => number): Float32Array {
  const raw = new Float32Array(TILE * TILE).map(() => rand());
  const out = new Float32Array(TILE * TILE);
  const r = 2;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      let sum = 0;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) sum += raw[((y + dy) & 255) * TILE + ((x + dx) & 255)];
      out[y * TILE + x] = sum / ((2 * r + 1) * (2 * r + 1));
    }
  }
  // растягиваем контраст к 0..1
  let min = 1;
  let max = 0;
  for (const v of out) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return out.map((v) => (v - min) / (max - min || 1));
}

function texturizeInk(ink: Canvas, tile: Float32Array): void {
  const ctx = ink.getContext('2d');
  const img = ctx.getImageData(0, 0, ink.width, ink.height);
  const d = img.data;
  const w = ink.width;
  for (let i = 3, p = 0; i < d.length; i += 4, p++) {
    if (d[i] === 0) continue;
    const x = p % w;
    const y = (p - x) / w;
    d[i] = d[i] * (0.72 + 0.28 * tile[(y & 255) * TILE + (x & 255)]);
  }
  ctx.putImageData(img, 0, 0);
}

/** PDF из картинок; размер листа — формат страницы или, для фото, 150 мм по ширине с сохранением пропорций. */
export async function pagesToPdf(pages: Canvas[], format: PageFormat | 'photo'): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('StudyWrite');
  const pt = 72 / 25.4;
  const first = pages[0];
  const { w, h } = format === 'photo' ? { w: 150, h: (150 * first.height) / first.width } : PAGE_SIZES[format];
  for (const c of pages) {
    const jpg = await pdf.embedJpg(await c.encode('jpeg', 90));
    const page = pdf.addPage([w * pt, h * pt]);
    page.drawImage(jpg, { x: 0, y: 0, width: w * pt, height: h * pt });
  }
  return pdf.save();
}

/** Таблица всех букв почерка — чтобы клиент проверил, всё ли распознано правильно. */
export async function renderAlphabetSheet(profile: LoadedProfile): Promise<Buffer> {
  ensureFonts();
  const cols = 12;
  const cellW = 90;
  const cellH = 100;
  const entries = [...profile.byChar.entries()];
  const rows = Math.ceil(entries.length / cols);
  const c = createCanvas(cols * cellW, Math.max(1, rows) * cellH);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  const scale = 38 / (profile.data.xHeight * profile.data.pxPerMm); // строчная ≈ 38 px
  entries.forEach(([ch, list], i) => {
    const x0 = (i % cols) * cellW;
    const y0 = Math.floor(i / cols) * cellH;
    ctx.strokeStyle = '#e6e9f0';
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, cellW - 1, cellH - 1);
    ctx.fillStyle = '#9aa3b5';
    ctx.font = `14px ${LABEL_FONT}`;
    ctx.fillText(ch, x0 + 5, y0 + 16);
    const g = list[0];
    const base = y0 + 70;
    const w = g.w * scale;
    ctx.drawImage(tint(g.image, INK_COLORS.blue), x0 + (cellW - w) / 2, base + g.top * profile.data.pxPerMm * scale, w, g.h * scale);
    ctx.strokeStyle = '#f0c4cc';
    ctx.beginPath();
    ctx.moveTo(x0 + 6, base);
    ctx.lineTo(x0 + cellW - 6, base);
    ctx.stroke();
  });
  return c.encode('png');
}
