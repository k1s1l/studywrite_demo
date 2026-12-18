/** Простые операции над изображением в градациях серого (без внешних зависимостей). */

export interface Gray {
  w: number;
  h: number;
  /** яркость 0..255 */
  data: Uint8ClampedArray;
}

export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const data = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    const a = rgba[j + 3] / 255;
    const lum = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
    data[i] = lum * a + 255 * (1 - a); // прозрачное — как белая бумага
  }
  return { w, h, data };
}

/**
 * Адаптивный порог: пиксель тёмный, если заметно темнее среднего по окну `win`.
 * Окно берём больше меток, иначе их середина «светлеет».
 */
export function adaptiveDark(g: Gray, win: number, ratio = 0.72): Uint8Array {
  const { w, h, data } = g;
  const W = w + 1;
  const integral = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += data[y * w + x];
      integral[(y + 1) * W + x + 1] = integral[y * W + x + 1] + row;
    }
  }
  const r = Math.max(1, Math.floor(win / 2));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum = integral[y1 * W + x1] - integral[y0 * W + x1] - integral[y1 * W + x0] + integral[y0 * W + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      out[y * w + x] = data[y * w + x] < mean * ratio ? 1 : 0;
    }
  }
  return out;
}

export interface Component {
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
}

/** Связные области (4-связность) бинарной маски. `labels` — номер области каждого пикселя (0 — фон). */
export function components(mask: Uint8Array, w: number, h: number): { list: Component[]; labels: Int32Array } {
  const labels = new Int32Array(w * h);
  const list: Component[] = [];
  const stack = new Int32Array(w * h);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    const id = list.length + 1;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = id;
    const c: Component = { area: 0, minX: w, minY: h, maxX: 0, maxY: 0, cx: 0, cy: 0 };
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      c.area++;
      c.cx += x;
      c.cy += y;
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;
      if (x > 0 && mask[p - 1] && !labels[p - 1]) { labels[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !labels[p + 1]) { labels[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && !labels[p - w]) { labels[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && !labels[p + w]) { labels[p + w] = id; stack[sp++] = p + w; }
    }
    c.cx /= c.area;
    c.cy /= c.area;
    list.push(c);
  }
  return { list, labels };
}

export type Point = { x: number; y: number };
/** Матрица 3×3 построчно; последний элемент = 1. */
export type Homography = number[];

/** Гомография по 4 парам точек: from[i] → to[i]. */
export function homography(from: Point[], to: Point[]): Homography {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: u, y: v } = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Гаусс с выбором главного элемента
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) throw new Error('degenerate homography');
    [A[col], A[piv]] = [A[piv], A[col]];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k < 9; k++) A[r][k] -= f * A[col][k];
    }
  }
  const h = A.map((row, i) => row[8] / row[i]);
  return [...h, 1];
}

export function project(H: Homography, x: number, y: number): Point {
  const d = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / d, y: (H[3] * x + H[4] * y + H[5]) / d };
}

/** Яркость в дробной точке (билинейно), за краем — белое. */
export function sample(g: Gray, x: number, y: number): number {
  if (x < 0 || y < 0 || x > g.w - 1 || y > g.h - 1) return 255;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(g.w - 1, x0 + 1);
  const y1 = Math.min(g.h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const d = g.data;
  const top = d[y0 * g.w + x0] * (1 - fx) + d[y0 * g.w + x1] * fx;
  const bot = d[y1 * g.w + x0] * (1 - fx) + d[y1 * g.w + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

/** Вырезает прямоугольник листа (мм) в растр `pxPerMm`, используя гомографию «мм листа → пиксели фото». */
export function warpRegion(g: Gray, H: Homography, x: number, y: number, w: number, h: number, pxPerMm: number): Gray {
  const W = Math.round(w * pxPerMm);
  const Hh = Math.round(h * pxPerMm);
  const data = new Uint8ClampedArray(W * Hh);
  for (let j = 0; j < Hh; j++) {
    for (let i = 0; i < W; i++) {
      const p = project(H, x + (i + 0.5) / pxPerMm, y + (j + 0.5) / pxPerMm);
      data[j * W + i] = sample(g, p.x, p.y);
    }
  }
  return { w: W, h: Hh, data };
}

export function percentile(values: Uint8ClampedArray, p: number): number {
  const hist = new Uint32Array(256);
  for (const v of values) hist[v]++;
  const target = values.length * p;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 255;
}
