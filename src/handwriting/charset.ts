/**
 * Набор символов шаблона почерка: что и сколько раз клиент пишет от руки.
 * Порядок записей = порядок клеток в шаблоне (страница за страницей, слева направо, сверху вниз).
 */
export const LOWER = 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюяёъыэ';
export const UPPER = 'АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯЁЪЫЭ';
export const DIGITS = '0123456789';
export const PUNCT = '.,!?:;-()«»"\'+=/%№*<>°×÷[]';

export interface TemplateEntry {
  char: string;
  variant: number; // 0-based
}

function repeat(chars: string, times: number): TemplateEntry[] {
  const out: TemplateEntry[] = [];
  for (const char of chars) for (let v = 0; v < times; v++) out.push({ char, variant: v });
  return out;
}

export const LATIN_LOWER = 'abcdefghijklmnopqrstuvwxyz';
export const LATIN_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const PER_PAGE = 120;

function chunk(list: TemplateEntry[]): TemplateEntry[][] {
  const out: TemplateEntry[][] = [];
  for (let i = 0; i < list.length; i += PER_PAGE) out.push(list.slice(i, i + PER_PAGE));
  return out;
}

/**
 * Страницы шаблона. 1–2: кириллица (строчные ×3 — их больше всего в тексте, заглавные ×2),
 * цифры ×2, знаки. 3 (по желанию): латиница для формул, ещё по варианту цифр и частых знаков.
 */
export const TEMPLATE_PAGES: TemplateEntry[][] = [
  ...chunk([...repeat(LOWER, 3), ...repeat(UPPER, 2), ...repeat(DIGITS, 2), ...repeat(PUNCT, 1)]),
  [
    ...repeat(LATIN_LOWER, 2),
    ...repeat(LATIN_UPPER, 1),
    ...[...DIGITS].map((char) => ({ char, variant: 2 })),
    ...[...'.,-()=+'].map((char) => ({ char, variant: 1 })),
  ],
];
export const TEMPLATE_ENTRIES: TemplateEntry[] = TEMPLATE_PAGES.flat();
/** Страницы, без которых почерк неполный (латиница — по желанию). */
export const REQUIRED_PAGES = 2;

/** Символы без «верхних» и «нижних» выносных — по ним меряем высоту строчных (x-height). */
export const X_HEIGHT_CHARS = 'аевгжзиклмнопстхчшыьэюя';

/** Похожие буквы латиницы и кириллицы: замена, если клиент не написал одну из них. */
const LATIN_TO_CYR: Record<string, string> = {
  a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', y: 'у', k: 'к', m: 'м',
  A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', I: 'І', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У',
};
export const LOOKALIKE: Record<string, string> = {
  ...LATIN_TO_CYR,
  ...Object.fromEntries(Object.entries(LATIN_TO_CYR).map(([l, c]) => [c, l])),
};

/** Типографские знаки → символы шаблона. */
const ALIASES: Record<string, string> = {
  '–': '-', '—': '-', '−': '-', '‐': '-',
  '“': '"', '”': '"', '„': '"', '’': "'", 'ʼ': "'", '‘': "'", '`': "'",
  '…': '...', '\u00a0': ' ',
};

/** Приводит текст к символам, которые есть в шаблоне (где возможно). */
export function normalizeText(text: string): string {
  let out = '';
  for (const ch of text.replace(/\r\n?/g, '\n')) out += ALIASES[ch] ?? ch;
  return out.replace(/\t/g, '    ');
}
