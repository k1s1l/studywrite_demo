import { createCanvas, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import { homography, project, type Point } from './imageOps';
import { rng } from './render';

/**
 * «Фото на столе»: готовую страницу кладём на стол и «снимаем телефоном» —
 * поворот и перспектива, тень под листом, неравномерный свет, тёплый оттенок, шум камеры.
 */
export type Surface = 'wood' | 'darkwood' | 'white';
export const SURFACES: Surface[] = ['wood', 'darkwood', 'white'];

export interface PhotoOptions {
  surface: Surface;
  seed: number;
  /** лист — страница зошита: тень от корешка слева */
  notebook: boolean;
}

const OUT_W = 1800;
const OUT_H = 2400;

function drawTable(ctx: SKRSContext2D, surface: Surface, rand: () => number): void {
  const W = OUT_W;
  const H = OUT_H;
  if (surface === 'white') {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#e9e6df');
    g.addColorStop(1, '#d9d5cc');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    return;
  }
  const dark = surface === 'darkwood';
  const base = dark ? [74, 50, 36] : [176, 133, 92];
  ctx.fillStyle = `rgb(${base.join(',')})`;
  ctx.fillRect(0, 0, W, H);
  // волокна: длинные изогнутые полосы вдоль досок (доски идут вертикально)
  const plank = 260 + rand() * 120;
  const offset = rand() * plank;
  for (let i = 0; i < 900; i++) {
    const x = rand() * W;
    const shade = (rand() - 0.5) * (dark ? 36 : 54);
    const c = base.map((v) => Math.max(0, Math.min(255, Math.round(v + shade))));
    ctx.strokeStyle = `rgba(${c.join(',')},${0.12 + rand() * 0.3})`;
    ctx.lineWidth = 1 + rand() * (rand() < 0.1 ? 9 : 3);
    ctx.beginPath();
    let px = x;
    ctx.moveTo(px, -20);
    for (let y = 0; y <= H + 40; y += 120) {
      px += (rand() - 0.5) * 6;
      ctx.lineTo(px + Math.sin(y / (300 + i)) * 4, y);
    }
    ctx.stroke();
  }
  // сучки
  for (let k = 0; k < 2; k++) {
    const x = rand() * W;
    const y = rand() * H;
    const g = ctx.createRadialGradient(x, y, 2, x, y, 40 + rand() * 30);
    g.addColorStop(0, `rgba(${dark ? '30,18,10' : '90,55,30'},0.55)`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(x, y, 30 + rand() * 20, 70 + rand() * 40, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // доски немного отличаются по тону
  for (let x = offset - plank; x < W; x += plank) {
    const t = (rand() - 0.5) * 0.22;
    ctx.fillStyle = t > 0 ? `rgba(255,235,210,${t})` : `rgba(20,10,0,${-t})`;
    ctx.fillRect(x, 0, plank, H);
  }
  // стыки досок
  ctx.strokeStyle = dark ? 'rgba(15,8,4,0.7)' : 'rgba(70,45,25,0.55)';
  ctx.lineWidth = 3;
  for (let x = offset; x < W; x += plank) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + (rand() - 0.5) * 8, H);
    ctx.stroke();
  }
}

/** Кладёт страницу на стол и возвращает «фото» (холст OUT_W×OUT_H). */
export function photographPage(page: Canvas, o: PhotoOptions): Canvas {
  const rand = rng(o.seed * 7919 + 13);
  const W = OUT_W;
  const H = OUT_H;
  const out = createCanvas(W, H);
  const ctx = out.getContext('2d');
  drawTable(ctx, o.surface, rand);

  // где лист в кадре: занимает ~80% высоты, немного повёрнут и снят чуть сверху-сбоку
  const pw = page.width;
  const ph = page.height;
  const hgt = H * (0.78 + rand() * 0.06);
  const wid = (hgt * pw) / ph;
  const cx = W / 2 + (rand() - 0.5) * W * 0.06;
  const cy = H / 2 + (rand() - 0.5) * H * 0.04;
  const ang = ((rand() - 0.5) * 7 * Math.PI) / 180;
  const keyTop = 0.02 + rand() * 0.035; // верх дальше от камеры — уже
  const skewX = (rand() - 0.5) * 0.03;
  const local: Point[] = [
    { x: -wid / 2 * (1 - keyTop) + skewX * wid, y: -hgt / 2 },
    { x: wid / 2 * (1 - keyTop) + skewX * wid, y: -hgt / 2 },
    { x: wid / 2, y: hgt / 2 },
    { x: -wid / 2, y: hgt / 2 },
  ];
  const quad = local.map((p) => ({ x: cx + p.x * Math.cos(ang) - p.y * Math.sin(ang), y: cy + p.x * Math.sin(ang) + p.y * Math.cos(ang) }));

  // тень под листом
  ctx.save();
  ctx.filter = 'blur(22px)';
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  quad.forEach((p, i) => (i ? ctx.lineTo(p.x + 14, p.y + 20) : ctx.moveTo(p.x + 14, p.y + 20)));
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // перенос страницы в кадр с перспективой
  const toPage = homography(quad, [
    { x: 0, y: 0 },
    { x: pw, y: 0 },
    { x: pw, y: ph },
    { x: 0, y: ph },
  ]);
  const src = page.getContext('2d').getImageData(0, 0, pw, ph).data;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const minX = Math.max(0, Math.floor(Math.min(...quad.map((p) => p.x))) - 2);
  const maxX = Math.min(W - 1, Math.ceil(Math.max(...quad.map((p) => p.x))) + 2);
  const minY = Math.max(0, Math.floor(Math.min(...quad.map((p) => p.y))) - 2);
  const maxY = Math.min(H - 1, Math.ceil(Math.max(...quad.map((p) => p.y))) + 2);
  const pxScale = pw / wid; // пикселей страницы на пиксель кадра
  const mm = pw / (o.notebook ? 165 : 210); // пикселей страницы на мм
  const bend = 0.04 + rand() * 0.04;
  const bendPhase = rand() * Math.PI;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const p = project(toPage, x + 0.5, y + 0.5);
      const edge = Math.min(p.x, pw - p.x, p.y, ph - p.y) / pxScale + 0.5;
      if (edge <= 0) continue;
      const a = Math.min(1, edge);
      // билинейная выборка
      const sx = Math.max(0, Math.min(pw - 1.001, p.x - 0.5));
      const sy = Math.max(0, Math.min(ph - 1.001, p.y - 0.5));
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const i00 = (y0 * pw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + pw * 4;
      const i11 = i01 + 4;
      // лист слегка изогнут: мягкие перепады яркости; у корешка зошита — тень
      let shade = 1 - bend * (0.5 - 0.5 * Math.cos((p.x / pw) * Math.PI * 2 + bendPhase)) * 0.6;
      if (o.notebook) shade *= 1 - 0.28 * Math.exp(-p.x / (7 * mm));
      const di = (y * W + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = src[i00 + ch] * (1 - fx) + src[i10 + ch] * fx;
        const bot = src[i01 + ch] * (1 - fx) + src[i11 + ch] * fx;
        const v = (top * (1 - fy) + bot * fy) * shade;
        d[di + ch] = d[di + ch] * (1 - a) + v * a;
      }
    }
  }

  // свет из окна, виньетка, тёплый баланс белого, приподнятые тени, шум матрицы
  const lightAng = rand() * Math.PI * 2;
  const lx = Math.cos(lightAng);
  const ly = Math.sin(lightAng);
  const tint = [1.0, 0.975 - rand() * 0.015, 0.925 - rand() * 0.03];
  let n = (o.seed * 2654435761) >>> 0;
  for (let y = 0; y < H; y++) {
    const ny = y / H - 0.5;
    for (let x = 0; x < W; x++) {
      const nx = x / W - 0.5;
      const light = 1.04 - 0.16 * (nx * lx + ny * ly + 0.5) - 0.3 * (nx * nx + ny * ny);
      const di = (y * W + x) * 4;
      n = (n * 1664525 + 1013904223) >>> 0;
      const noise = ((n >>> 24) - 128) / 128 * 4.5;
      for (let ch = 0; ch < 3; ch++) d[di + ch] = 10 + (d[di + ch] * light * tint[ch]) * 0.94 + noise;
    }
  }
  ctx.putImageData(img, 0, 0);

  // лёгкая мягкость объектива
  const soft = createCanvas(W, H);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(0.6px)';
  sctx.drawImage(out, 0, 0);
  return soft;
}
