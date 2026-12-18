import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { zipSync } from 'fflate';
import { logger } from '../logger';
import { REQUIRED_PAGES } from './charset';
import { decodePhoto, readTemplatePage, TemplateReadError, type PageResult } from './extract';
import { photographPage, type Surface } from './photo';
import { buildProfile, loadProfile, type HandProfileData, type LoadedProfile } from './profile';
import { pagesToPdf, renderAlphabetSheet, renderText, type RenderOptions } from './render';
import { renderTemplatePdf } from './template';

export class HandError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

export interface PhotoReport {
  file: string;
  ok: boolean;
  page?: number;
  letters?: number;
  empty?: number;
  error?: string;
}

export interface ProfileInfo {
  id: string;
  glyphCount: number;
  pages: number[];
  missing: string[];
  complete: boolean;
  createdAt: string;
}

/** Служебные данные почерка (отдельный файл, без букв). */
interface Meta {
  /** sha256 секретного ключа; сам ключ хранится только в браузере клиента */
  tokenHash: string;
  /** клиент подтвердил, что это его собственный почерк */
  consentAt: string;
  createdAt: string;
  lastUsedAt: string;
  renderCount: number;
  pageCount: number;
}

export interface Photo {
  name: string;
  data: Buffer;
}

export type Output = 'preview' | 'pdf' | 'images';
export interface Look {
  style: 'flat' | 'photo';
  surface: Surface;
}

const CACHE_SIZE = 20;
const ID_RE = /^[0-9a-f-]{36}$/;

/**
 * Почерки клиентов: распознавание шаблона, хранение, письмо текста.
 * Хранение — файлы в DATA_DIR/profiles: <id>.json (буквы) и <id>.meta.json (ключ, даты, счётчики).
 */
export class HandwritingService {
  private readonly dir: string;
  private readonly cache = new Map<string, LoadedProfile>();
  private templatePdf: Promise<Uint8Array> | null = null;

  constructor(
    dataDir: string,
    private readonly keepDays = 180,
  ) {
    this.dir = path.join(dataDir, 'profiles');
  }

  templatePdfBytes(): Promise<Uint8Array> {
    this.templatePdf ??= renderTemplatePdf().catch((e) => {
      this.templatePdf = null;
      throw e;
    });
    return this.templatePdf;
  }

  private paths(id: string) {
    if (!ID_RE.test(id)) throw new HandError('Почерк не знайдено', 404);
    return { data: path.join(this.dir, `${id}.json`), meta: path.join(this.dir, `${id}.meta.json`) };
  }

  private static hash(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /** Атомарная запись: сначала во временный файл, потом переименование. */
  private static async write(file: string, value: unknown): Promise<void> {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
    await fs.rename(tmp, file);
  }

  /** Распознаёт фото; ошибки по отдельным фото возвращает в отчёте, а не бросает. */
  async readPhotos(photos: Photo[]): Promise<{ pages: PageResult[]; report: PhotoReport[] }> {
    const pages: PageResult[] = [];
    const report: PhotoReport[] = [];
    for (const p of photos) {
      try {
        const r = readTemplatePage(await decodePhoto(p.data));
        pages.push(r);
        report.push({ file: p.name, ok: true, page: r.page + 1, letters: r.glyphs.length, empty: r.empty.length });
      } catch (e) {
        if (!(e instanceof TemplateReadError)) logger.error({ err: e }, 'photo failed');
        report.push({ file: p.name, ok: false, error: e instanceof TemplateReadError ? e.message : 'Не вдалося обробити фото' });
      }
    }
    return { pages, report };
  }

  private toInfo(id: string, data: HandProfileData, meta: Meta): ProfileInfo {
    const complete = [...Array(REQUIRED_PAGES).keys()].every((p) => data.pages.includes(p));
    return { id, glyphCount: data.glyphs.length, pages: data.pages.map((p) => p + 1), missing: data.missing, complete, createdAt: meta.createdAt };
  }

  async create(photos: Photo[], consent: boolean): Promise<{ info: ProfileInfo | null; token: string | null; report: PhotoReport[] }> {
    if (!consent) throw new HandError('Підтвердіть, що це ваш власний почерк');
    const { pages, report } = await this.readPhotos(photos);
    if (!pages.length) return { info: null, token: null, report };
    const data = await buildProfile(pages);
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(24).toString('base64url');
    const now = new Date().toISOString();
    const meta: Meta = { tokenHash: HandwritingService.hash(token), consentAt: now, createdAt: now, lastUsedAt: now, renderCount: 0, pageCount: 0 };
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const p = this.paths(id);
    await HandwritingService.write(p.data, data);
    await HandwritingService.write(p.meta, meta);
    logger.info({ profile: id, glyphs: data.glyphs.length }, 'profile created');
    return { info: this.toInfo(id, data, meta), token, report };
  }

  private async readMeta(id: string): Promise<Meta> {
    try {
      return JSON.parse(await fs.readFile(this.paths(id).meta, 'utf8')) as Meta;
    } catch (e) {
      if (e instanceof HandError) throw e;
      throw new HandError('Почерк не знайдено', 404);
    }
  }

  private async authorize(id: string, token: string): Promise<Meta> {
    const meta = await this.readMeta(id);
    const ok =
      typeof token === 'string' &&
      token.length > 0 &&
      crypto.timingSafeEqual(Buffer.from(meta.tokenHash, 'hex'), Buffer.from(HandwritingService.hash(token), 'hex'));
    if (!ok) throw new HandError('Почерк не знайдено', 404);
    return meta;
  }

  private async touch(id: string, meta: Meta, rendered?: number): Promise<void> {
    meta.lastUsedAt = new Date().toISOString();
    if (rendered !== undefined) {
      meta.renderCount++;
      meta.pageCount += rendered;
    }
    await HandwritingService.write(this.paths(id).meta, meta);
  }

  private async readData(id: string): Promise<HandProfileData> {
    try {
      return JSON.parse(await fs.readFile(this.paths(id).data, 'utf8')) as HandProfileData;
    } catch {
      throw new HandError('Почерк не знайдено', 404);
    }
  }

  private async loaded(id: string): Promise<LoadedProfile> {
    const hit = this.cache.get(id);
    if (hit) {
      this.cache.delete(id);
      this.cache.set(id, hit);
      return hit;
    }
    const p = await loadProfile(await this.readData(id));
    this.cache.set(id, p);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    return p;
  }

  async info(id: string, token: string): Promise<ProfileInfo> {
    const meta = await this.authorize(id, token);
    return this.toInfo(id, await this.readData(id), meta);
  }

  /** Дописывает страницы шаблона: заново загруженная страница заменяет прежнюю. */
  async addPages(id: string, token: string, photos: Photo[]): Promise<{ info: ProfileInfo; report: PhotoReport[] }> {
    const meta = await this.authorize(id, token);
    const { pages, report } = await this.readPhotos(photos);
    let data = await this.readData(id);
    if (pages.length) {
      data = await buildProfile(pages, data);
      await HandwritingService.write(this.paths(id).data, data);
      this.cache.delete(id);
    }
    await this.touch(id, meta);
    return { info: this.toInfo(id, data, meta), report };
  }

  async alphabet(id: string, token: string): Promise<Buffer> {
    await this.authorize(id, token);
    return renderAlphabetSheet(await this.loaded(id));
  }

  async render(id: string, token: string, text: string, opts: Partial<RenderOptions>, output: Output, look: Look = { style: 'flat', surface: 'wood' }) {
    const meta = await this.authorize(id, token);
    if (!text.trim()) throw new HandError('Введіть текст');
    const profile = await this.loaded(id);
    const r = renderText(profile, text, opts);
    const final = output === 'preview' ? r.pages.slice(0, 5) : r.pages;
    const photo = look.style === 'photo';
    const seed = opts.seed ?? 1;
    const shots: Canvas[] = photo
      ? final.map((c, i) => photographPage(c, { surface: look.surface, seed: seed + i, notebook: opts.format === 'notebook' }))
      : final;
    await this.touch(id, meta, output === 'preview' ? undefined : r.pages.length);
    const info = { missing: r.missing, truncated: r.truncated, pages: r.pages.length };
    if (output === 'pdf') return { kind: 'pdf' as const, data: Buffer.from(await pagesToPdf(shots, photo ? 'photo' : (opts.format ?? 'a4'))), ...info };
    if (output === 'images') {
      const jpgs = await Promise.all(shots.map((c) => c.encode('jpeg', photo ? 86 : 90)));
      if (jpgs.length === 1) return { kind: 'jpg' as const, data: jpgs[0], ...info };
      const files: Record<string, [Uint8Array, { level: 0 }]> = {};
      jpgs.forEach((b, i) => (files[`storinka-${i + 1}.jpg`] = [new Uint8Array(b), { level: 0 }]));
      return { kind: 'zip' as const, data: Buffer.from(zipSync(files)), ...info };
    }
    const previews: string[] = [];
    for (const c of shots) {
      const small = createCanvas(1000, Math.round((c.height * 1000) / c.width));
      small.getContext('2d').drawImage(c, 0, 0, small.width, small.height);
      previews.push(`data:image/jpeg;base64,${(await small.encode('jpeg', 82)).toString('base64')}`);
    }
    return { kind: 'preview' as const, previews, ...info };
  }

  async remove(id: string, token: string): Promise<void> {
    await this.authorize(id, token);
    await this.drop(id);
  }

  private async drop(id: string): Promise<void> {
    const p = this.paths(id);
    await fs.rm(p.data, { force: true });
    await fs.rm(p.meta, { force: true });
    this.cache.delete(id);
  }

  /** Удаляет почерки, которыми не пользовались `keepDays` дней. */
  async purgeStale(now = new Date()): Promise<number> {
    const before = now.getTime() - this.keepDays * 86_400_000;
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      const m = /^([0-9a-f-]{36})\.meta\.json$/.exec(name);
      if (!m) continue;
      try {
        const meta = await this.readMeta(m[1]);
        if (Date.parse(meta.lastUsedAt) < before) {
          await this.drop(m[1]);
          removed++;
        }
      } catch (err) {
        logger.warn({ err, file: name }, 'purge: skip');
      }
    }
    return removed;
  }

  /** Сколько почерков сейчас хранится (для логов/проверки). */
  async count(): Promise<number> {
    try {
      return (await fs.readdir(this.dir)).filter((n) => n.endsWith('.meta.json')).length;
    } catch {
      return 0;
    }
  }
}
