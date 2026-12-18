import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { PER_PAGE, TEMPLATE_PAGES, type TemplateEntry } from './charset';
import { ensureFonts, LABEL_FONT } from './fonts';

/**
 * Геометрия шаблона (всё в миллиметрах, A4 210×297, начало — левый верхний угол).
 * Четыре квадратных метки по углам: левая верхняя сплошная, остальные — с белым центром.
 * По ним находим лист на фото, выравниваем перспективу и узнаём, где верх.
 */
export const PAGE_W = 210;
export const PAGE_H = 297;
export const MARKER = 10; // сторона метки
export const MARKER_HOLE = 4; // белый центр у «кольцевых» меток
export const MARKERS = {
  tl: { x: 15, y: 15 },
  tr: { x: 195, y: 15 },
  br: { x: 195, y: 282 },
  bl: { x: 15, y: 282 },
} as const;

/** Код страницы: 4 квадратика между верхними метками (2 бита номера + 2 бита контроля). */
export const CODE_Y = 12;
export const CODE_SIZE = 6;
export const CODE_XS = [78, 92, 106, 120];

export const GRID_X = 15;
export const GRID_Y = 34;
export const COLS = 10;
export const ROWS = 12;
export const CELL_W = 18;
export const CELL_H = 20;
export const LABEL_H = 4; // полоска с подписью буквы сверху клетки
/** Окно для письма внутри клетки и положение линий (от верха окна). */
export const BOX_H = CELL_H - LABEL_H; // 16
export const BASELINE = 11;
export const MIDLINE = 6;
export const PAGE_COUNT = TEMPLATE_PAGES.length;
if (COLS * ROWS !== PER_PAGE) throw new Error('template grid mismatch');

export interface CellBox {
  entry: TemplateEntry;
  /** окно для письма (без подписи) */
  x: number;
  y: number;
  w: number;
  h: number;
  /** базовая линия в координатах листа */
  baselineY: number;
}

export function cellsOfPage(page: number): CellBox[] {
  const entries = TEMPLATE_PAGES[page] ?? [];
  return entries.map((entry, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const x = GRID_X + col * CELL_W;
    const y = GRID_Y + row * CELL_H + LABEL_H;
    return { entry, x, y, w: CELL_W, h: BOX_H, baselineY: y + BASELINE };
  });
}

/** Биты кода страницы: номер (2 бита) и его инверсия — защита от ошибочного чтения. */
export function pageCodeBits(page: number): boolean[] {
  const b0 = (page & 1) === 1;
  const b1 = (page & 2) === 2;
  return [b0, b1, !b0, !b1];
}

export function decodePageCode(bits: boolean[]): number | null {
  if (bits.length !== 4 || bits[0] === bits[2] || bits[1] === bits[3]) return null;
  return (bits[0] ? 1 : 0) + (bits[1] ? 2 : 0);
}

/** Рисует страницу шаблона на canvas с разрешением `pxPerMm`. */
export function drawTemplatePage(ctx: SKRSContext2D, page: number, pxPerMm: number): void {
  ensureFonts();
  const s = pxPerMm;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_W * s, PAGE_H * s);

  // метки
  ctx.fillStyle = '#000000';
  for (const [name, m] of Object.entries(MARKERS)) {
    ctx.fillRect((m.x - MARKER / 2) * s, (m.y - MARKER / 2) * s, MARKER * s, MARKER * s);
    if (name !== 'tl') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect((m.x - MARKER_HOLE / 2) * s, (m.y - MARKER_HOLE / 2) * s, MARKER_HOLE * s, MARKER_HOLE * s);
      ctx.fillStyle = '#000000';
    }
  }
  // код страницы
  pageCodeBits(page).forEach((on, i) => {
    if (on) ctx.fillRect(CODE_XS[i] * s, CODE_Y * s, CODE_SIZE * s, CODE_SIZE * s);
  });

  // заголовок
  ctx.fillStyle = '#555555';
  ctx.font = `${3.2 * s}px ${LABEL_FONT}`;
  ctx.fillText(
    `StudyWrite · Шаблон почерку · сторінка ${page + 1} з ${PAGE_COUNT}${page >= 2 ? ' (латиниця, за бажанням)' : ''}`,
    26 * s,
    24 * s,
  );
  ctx.font = `${2.5 * s}px ${LABEL_FONT}`;
  ctx.fillText(
    'Пишіть темною ручкою одну літеру в клітинку, на сірій лінії, як зазвичай. Сфотографуйте весь аркуш рівно, всі 4 чорні квадрати мають бути в кадрі.',
    15 * s,
    30 * s,
    180 * s,
  );

  // клетки
  const cells = cellsOfPage(page);
  ctx.lineWidth = 0.25 * s;
  for (const c of cells) {
    const top = c.y - LABEL_H;
    ctx.strokeStyle = '#c4c4c4';
    ctx.setLineDash([]);
    ctx.strokeRect(c.x * s, top * s, c.w * s, CELL_H * s);
    // подпись
    ctx.fillStyle = '#9a9a9a';
    ctx.font = `${2.8 * s}px ${LABEL_FONT}`;
    ctx.fillText(c.entry.char, (c.x + 1.2) * s, (top + 3.2) * s);
    // базовая и средняя линии — пунктир
    ctx.strokeStyle = '#cfcfcf';
    ctx.setLineDash([0.8 * s, 0.8 * s]);
    for (const ly of [c.baselineY, c.y + MIDLINE]) {
      ctx.beginPath();
      ctx.moveTo((c.x + 1.5) * s, ly * s);
      ctx.lineTo((c.x + c.w - 1.5) * s, ly * s);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export async function renderTemplatePng(page: number, pxPerMm = 12): Promise<Buffer> {
  const canvas = createCanvas(Math.round(PAGE_W * pxPerMm), Math.round(PAGE_H * pxPerMm));
  drawTemplatePage(canvas.getContext('2d'), page, pxPerMm);
  return canvas.encode('png');
}

/** PDF шаблона для печати (все страницы, 300 dpi). */
export async function renderTemplatePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('StudyWrite — шаблон почерку');
  const ptPerMm = 72 / 25.4;
  for (let p = 0; p < PAGE_COUNT; p++) {
    const png = await pdf.embedPng(await renderTemplatePng(p, 300 / 25.4));
    const page = pdf.addPage([PAGE_W * ptPerMm, PAGE_H * ptPerMm]);
    page.drawImage(png, { x: 0, y: 0, width: PAGE_W * ptPerMm, height: PAGE_H * ptPerMm });
  }
  return pdf.save();
}
