import fs from 'node:fs';
import { GlobalFonts } from '@napi-rs/canvas';

const LABEL_FAMILY = 'SWLabel';
/** для ctx.font: свой шрифт, а в браузере — системный без засечек */
export const LABEL_FONT = `${LABEL_FAMILY}, Arial, sans-serif`;
const CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
];
let done = false;

/** Шрифт для подписей шаблона (кириллица). В Docker ставится пакет fonts-dejavu-core. */
export function ensureFonts(): void {
  if (done) return;
  done = true;
  const file = CANDIDATES.find((f) => fs.existsSync(f));
  if (file) GlobalFonts.registerFromPath(file, LABEL_FAMILY);
}
