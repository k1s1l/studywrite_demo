import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normalizeText, TEMPLATE_PAGES } from '../src/handwriting/charset';
import { decodePhoto, readTemplatePage, TemplateReadError, type PageResult } from '../src/handwriting/extract';
import { buildProfile, loadProfile, type LoadedProfile } from '../src/handwriting/profile';
import { renderText } from '../src/handwriting/render';
import { decodePageCode, PAGE_COUNT, pageCodeBits, renderTemplatePdf, renderTemplatePng } from '../src/handwriting/template';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HandwritingService } from '../src/handwriting/HandwritingService';
import { createApp } from '../src/server';
import { fakePhoto } from './handwritingFixtures';

// «Фото» заполненного шаблона генерируются один раз на весь файл (это небыстро)
const photos: Buffer[] = [];
beforeAll(async () => {
  photos[0] = await fakePhoto(0, { rotateDeg: 3, keystone: 0.04, shadow: 0.3, skip: [5] });
  photos[1] = await fakePhoto(1, { rotateDeg: 182, shadow: 0.2 });
  photos[2] = await fakePhoto(2, { rotateDeg: 92, outW: 2600, outH: 2000 });
}, 60_000);

describe('шаблон', () => {
  it('код страницы читается обратно и отличает ошибки', () => {
    for (let p = 0; p < 4; p++) expect(decodePageCode(pageCodeBits(p))).toBe(p);
    expect(decodePageCode([true, true, true, true])).toBeNull();
  });

  it('PDF шаблона: 3 страницы, в каждой не больше 120 клеток', async () => {
    const pdf = await PDFDocument.load(await renderTemplatePdf());
    expect(pdf.getPageCount()).toBe(PAGE_COUNT);
    expect(PAGE_COUNT).toBe(3);
    for (const page of TEMPLATE_PAGES) expect(page.length).toBeLessThanOrEqual(120);
  });
});

describe('распознавание фото шаблона', () => {
  let results: PageResult[];
  beforeAll(async () => {
    results = [];
    for (const p of photos) results.push(readTemplatePage(await decodePhoto(p)));
  }, 60_000);

  it('находит лист при наклоне, перспективе, тени и повороте на 90° и 180°', () => {
    expect(results.map((r) => r.page)).toEqual([0, 1, 2]);
    expect(results[0].glyphs).toHaveLength(TEMPLATE_PAGES[0].length - 1);
    expect(results[1].glyphs).toHaveLength(TEMPLATE_PAGES[1].length);
    expect(results[2].glyphs).toHaveLength(TEMPLATE_PAGES[2].length);
  });

  it('пустая клетка попадает в список пустых, а не в буквы', () => {
    expect(results[0].empty).toEqual([TEMPLATE_PAGES[0][5]]);
  });

  it('буквы на месте: «а» стоит на базовой линии, «р» уходит ниже неё', () => {
    const a = results[0].glyphs.find((g) => g.char === 'а')!;
    const r = results[0].glyphs.find((g) => g.char === 'р')!;
    const bottom = (g: typeof a) => g.top + g.h / 10;
    expect(Math.abs(bottom(a))).toBeLessThan(0.8);
    expect(bottom(r)).toBeGreaterThan(1.5);
    expect(a.h).toBeLessThan(r.h);
  });

  it('порожній шаблон → помилка «впишіть літери»; дрібна сторінка на великому скриншоті читається', async () => {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    await expect(async () => readTemplatePage(await decodePhoto(await renderTemplatePng(0, 8)))).rejects.toThrow(/порожній/);
    const img = await loadImage(photos[0]);
    const c = createCanvas(1920, 1080);
    const x = c.getContext('2d');
    x.fillStyle = '#525659';
    x.fillRect(0, 0, 1920, 1080);
    x.drawImage(img, 760, 290, (500 * img.width) / img.height, 500);
    expect(readTemplatePage(await decodePhoto(await c.encode('png'))).page).toBe(0);
  });

  it('не шаблон → понятная ошибка', async () => {
    const { createCanvas } = await import('@napi-rs/canvas');
    const c = createCanvas(1200, 1600);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ddd';
    ctx.fillRect(0, 0, 1200, 1600);
    ctx.fillStyle = '#333';
    ctx.fillRect(500, 700, 300, 40);
    await expect(async () => readTemplatePage(await decodePhoto(await c.encode('png')))).rejects.toThrow(TemplateReadError);
    await expect(decodePhoto(Buffer.from('not an image'))).rejects.toThrow(TemplateReadError);
  });
});

describe('письмо текста', () => {
  let prof: LoadedProfile;
  beforeAll(async () => {
    const pages: PageResult[] = [];
    for (const p of photos.slice(0, 2)) pages.push(readTemplatePage(await decodePhoto(p)));
    prof = await loadProfile(await buildProfile(pages));
  }, 60_000);

  it('без латиницы похожие буквы заменяются кириллицей, остальные — в списке пропущенных', () => {
    const r = renderText(prof, 'I = U / R, Ом');
    expect(r.missing.sort()).toEqual(['R', 'U']);
    expect(r.pages).toHaveLength(1);
  });

  it('длинный текст переносится на новые страницы; лимит страниц соблюдается', () => {
    const long = Array.from({ length: 600 }, (_, i) => `слово${i % 10}`).join(' ');
    const r = renderText(prof, long, { maxPages: 50 });
    expect(r.pages.length).toBeGreaterThan(1);
    const cut = renderText(prof, long, { maxPages: 1 });
    expect(cut.pages).toHaveLength(1);
    expect(cut.truncated).toBe(true);
  });

  it('одинаковое зерно — одинаковая страница, другое — другая', async () => {
    const png = async (seed: number) => (await renderText(prof, 'Привіт, світ!', { seed }).pages[0].encode('png')).toString('base64');
    expect(await png(5)).toBe(await png(5));
    expect(await png(5)).not.toBe(await png(6));
  });

  it('типографские знаки приводятся к знакам шаблона', () => {
    expect(normalizeText('«Так» — це… ’')).toBe("«Так» - це... '");
  });
});

describe('API сайта', () => {
  let app: ReturnType<typeof createApp>;
  let hw: HandwritingService;
  beforeEach(async () => {
    hw = new HandwritingService(await fs.mkdtemp(path.join(os.tmpdir(), 'hw-test-')));
    app = createApp(hw);
  });

  const create = () =>
    request(app).post('/api/profiles').field('consent', 'true').attach('photos', photos[0], 'p1.jpg').attach('photos', photos[1], 'p2.jpg');

  it('проверка живости и защитные заголовки', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    const page = await request(app).get('/');
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    expect((await request(app).get('/api/profiles/../../etc/passwd')).status).toBe(404);
    expect((await request(app).get('/api/profiles/not-an-id').set('X-Profile-Token', 'x')).status).toBe(404);
  });

  it('шаблон отдаётся как PDF', async () => {
    const res = await request(app).get('/api/template.pdf').buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (d: Buffer) => parts.push(d));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('без согласия «это мой почерк» — отказ', async () => {
    const res = await request(app).post('/api/profiles').attach('photos', photos[0], 'p1.jpg');
    expect(res.status).toBe(400);
    expect(await hw.count()).toBe(0);
  });

  it('полный путь: фото → почерк → предпросмотр → PDF → латиница → удаление', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    const { info, token } = res.body;
    expect(info.pages).toEqual([1, 2]);
    expect(info.complete).toBe(true);
    expect(res.body.report.every((r: { ok: boolean }) => r.ok)).toBe(true);
    const auth = { 'X-Profile-Token': token };

    // без ключа и с чужим ключом — как будто почерка нет
    expect((await request(app).get(`/api/profiles/${info.id}`)).status).toBe(404);
    expect((await request(app).get(`/api/profiles/${info.id}`).set('X-Profile-Token', 'x'.repeat(32))).status).toBe(404);
    expect((await request(app).get(`/api/profiles/${info.id}`).set(auth)).body.glyphCount).toBe(info.glyphCount);

    const pre = await request(app).post(`/api/profiles/${info.id}/render`).set(auth).send({ text: 'Закон Ома: I = U / R', options: { paper: 'lines' } });
    expect(pre.status).toBe(200);
    expect(pre.body.previews[0]).toMatch(/^data:image\/jpeg;base64,/);
    expect(pre.body.missing.sort()).toEqual(['R', 'U']);

    const pdf = await request(app).post(`/api/profiles/${info.id}/render`).set(auth).send({ text: 'Привіт', output: 'pdf' }).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    const more = await request(app).post(`/api/profiles/${info.id}/pages`).set(auth).attach('photos', photos[2], 'p3.jpg');
    expect(more.status).toBe(200);
    expect(more.body.info.pages).toEqual([1, 2, 3]);
    const pre2 = await request(app).post(`/api/profiles/${info.id}/render`).set(auth).send({ text: 'I = U / R' });
    expect(pre2.body.missing).toEqual([]);

    const alpha = await request(app).get(`/api/profiles/${info.id}/alphabet.png`).set(auth);
    expect(alpha.status).toBe(200);
    expect(alpha.headers['content-type']).toContain('image/png');

    expect((await request(app).delete(`/api/profiles/${info.id}`).set(auth)).status).toBe(204);
    expect((await request(app).get(`/api/profiles/${info.id}`).set(auth)).status).toBe(404);
  }, 60_000);

  it('«фото на столе»: предпросмотр, один JPG, несколько страниц — ZIP с JPG', async () => {
    const { info, token } = (await create()).body;
    const r = (body: object) =>
      request(app)
        .post(`/api/profiles/${info.id}/render`)
        .set('X-Profile-Token', token)
        .send(body)
        .buffer(true)
        .parse((res, cb) => {
          const parts: Buffer[] = [];
          res.on('data', (d: Buffer) => parts.push(d));
          res.on('end', () => cb(null, Buffer.concat(parts)));
        });
    const look = { style: 'photo', surface: 'darkwood' };
    const pre = await request(app).post(`/api/profiles/${info.id}/render`).set('X-Profile-Token', token).send({ text: 'Привіт · світ', look });
    expect(pre.status).toBe(200);
    expect(pre.body.missing).toEqual([]); // «·» рисуется приподнятой точкой
    const one = await r({ text: 'Привіт', output: 'images', look });
    expect(one.headers['content-type']).toContain('image/jpeg');
    expect((one.body as Buffer).subarray(0, 2).toString('hex')).toBe('ffd8');
    const long = Array.from({ length: 500 }, () => 'слово').join(' ');
    const zip = await r({ text: long, output: 'images', look, options: { letterSize: 5 } });
    expect(zip.headers['content-type']).toContain('application/zip');
    const { unzipSync } = await import('fflate');
    const files = Object.keys(unzipSync(new Uint8Array(zip.body as Buffer)));
    expect(files.length).toBeGreaterThan(1);
    expect(files[0]).toBe('storinka-1.jpg');
    expect((await r({ text: 'a', look: { style: 'photo', surface: 'marble' } })).status).toBe(400);
  }, 60_000);

  it('нечитаемое фото — отчёт с причиной, почерк не создаётся', async () => {
    const res = await request(app).post('/api/profiles').field('consent', 'true').attach('photos', Buffer.from('junk'), 'x.jpg');
    expect(res.status).toBe(422);
    expect(res.body.info).toBeNull();
    expect(res.body.report[0].ok).toBe(false);
    expect(res.body.report[0].error).toBeTruthy();
  });

  it('проверка ввода: пустой текст, неверные опции, слишком длинный текст', async () => {
    const { info, token } = (await create()).body;
    const r = (body: object) => request(app).post(`/api/profiles/${info.id}/render`).set('X-Profile-Token', token).send(body);
    expect((await r({ text: '   ' })).status).toBe(400);
    expect((await r({ text: 'a', options: { paper: 'gold' } })).status).toBe(400);
    expect((await r({ text: 'a'.repeat(20_001) })).status).toBe(400);
  }, 30_000);

  it('старые почерки удаляются через полгода без использования', async () => {
    const { info, token } = (await create()).body;
    expect(await hw.purgeStale(new Date(Date.now() + 100 * 86_400_000))).toBe(0);
    expect(await hw.purgeStale(new Date(Date.now() + 181 * 86_400_000))).toBe(1);
    expect(await hw.count()).toBe(0);
    expect((await request(app).get(`/api/profiles/${info.id}`).set('X-Profile-Token', token)).status).toBe(404);
  }, 30_000);
});
