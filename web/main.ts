// Сайт «Ваш почерк» целиком в браузере (GitHub Pages): фото и почерк никуда не отправляются.
import { REQUIRED_PAGES } from '../src/handwriting/charset';
import { decodePhoto, readTemplatePage, TemplateReadError, type PageResult } from '../src/handwriting/extract';
import { photographPage, type Surface } from '../src/handwriting/photo';
import { cutSelection, lettersFromPhoto, PHOTO_PAGE_BASE, type Selection } from '../src/handwriting/fromPhoto';
import { DIGITS, LOWER, UPPER } from '../src/handwriting/charset';
import type { Gray } from '../src/handwriting/imageOps';
import { buildProfile, loadProfile, type HandProfileData, type LoadedProfile } from '../src/handwriting/profile';
import { pagesToPdf, renderAlphabetSheet, renderText, type Ink, type PageFormat, type Paper } from '../src/handwriting/render';
import { renderTemplatePdf } from '../src/handwriting/template';
import { zipSync } from 'fflate';

const KEY = 'studywrite.hand.local.v1';
const MAX_TEXT = 20_000;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let data: HandProfileData | null = null;
let loaded: LoadedProfile | null = null;
let seed = 1;
let alphabetUrl: string | null = null;

const idle = () => new Promise((r) => setTimeout(r, 30)); // дать браузеру перерисовать «загрузку»

function toast(msg: string, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout((toast as unknown as { timer?: number }).timer);
  (toast as unknown as { timer?: number }).timer = window.setTimeout(() => (t.hidden = true), err ? 6000 : 3500);
}
function busy(btn: HTMLButtonElement, on: boolean) {
  btn.classList.toggle('busy', on);
  btn.disabled = on;
}
function saveLocal(): boolean {
  try {
    if (data) localStorage.setItem(KEY, JSON.stringify(data));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    toast('Браузер не дав зберегти почерк (мало місця). Він працюватиме до закриття сторінки.', true);
    return false;
  }
}
function download(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function readFiles(files: FileList) {
  const pages: PageResult[] = [];
  const report: { file: string; ok: boolean; text: string }[] = [];
  for (const f of [...files].slice(0, 3)) {
    try {
      const r = readTemplatePage(await decodePhoto(new Uint8Array(await f.arrayBuffer()) as never));
      pages.push(r);
      report.push({ file: f.name, ok: true, text: `сторінка ${r.page + 1}, розпізнано літер: ${r.glyphs.length}` + (r.empty.length ? `, порожніх клітинок: ${r.empty.length}` : '') });
    } catch (e) {
      report.push({ file: f.name, ok: false, text: e instanceof TemplateReadError ? e.message : 'Не вдалося обробити фото' });
      if (!(e instanceof TemplateReadError)) console.error(e);
    }
    await idle();
  }
  return { pages, report };
}

function showReport(list: { file: string; ok: boolean; text: string }[]) {
  const ul = $('report');
  ul.innerHTML = '';
  for (const r of list) {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = r.file + ': ';
    const s = document.createElement('span');
    s.className = r.ok ? 'ok' : 'bad';
    s.textContent = r.text;
    li.append(b, s);
    ul.append(li);
  }
}

async function showProfile() {
  const has = !!data;
  $('noProfile').hidden = has;
  $('hasProfile').hidden = !has;
  for (const id of ['previewBtn', 'shuffleBtn', 'pdfBtn', 'jpgBtn']) $<HTMLButtonElement>(id).disabled = !has;
  $('step3').classList.toggle('disabled', !has);
  if (!data) return;
  loaded = await loadProfile(data);
  const tpl = data.pages.filter((p) => p < PHOTO_PAGE_BASE).map((p) => p + 1);
  const photos = data.pages.filter((p) => p >= PHOTO_PAGE_BASE).length;
  const need = tpl.length ? [...Array(REQUIRED_PAGES).keys()].map((p) => p + 1).filter((p) => !tpl.includes(p)) : [];
  const st = $('profileStatus');
  st.className = 'status' + (need.length || data.missing.length ? ' partial' : '');
  const src = [tpl.length ? `сторінки шаблону ${tpl.join(', ')}` : '', photos ? `фото зошита: ${photos}` : ''].filter(Boolean).join('; ');
  let msg = `Почерк збережено у цьому браузері: ${data.glyphs.length} літер (${src}).`;
  if (need.length) msg += ` Додайте ще сторінку ${need.join(' і ')} шаблону.`;
  if (data.missing.length) msg += ` Ще немає: ${data.missing.slice(0, 40).join(' ')}${data.missing.length > 40 ? '…' : ''} — ці символи буде пропущено.`;
  st.textContent = msg;
  const png = await renderAlphabetSheet(loaded);
  if (alphabetUrl) URL.revokeObjectURL(alphabetUrl);
  alphabetUrl = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
  $<HTMLImageElement>('alphabetImg').src = alphabetUrl;
}

// --- крок 1: шаблон ---
$('templateBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  const btn = e.currentTarget as HTMLButtonElement;
  busy(btn, true);
  await idle();
  try {
    download(await renderTemplatePdf(), 'shablon-pocherku.pdf', 'application/pdf');
  } catch (err) {
    console.error(err);
    toast('Не вдалося створити шаблон', true);
  } finally {
    busy(btn, false);
  }
});

// --- крок 2: фото ---
const updateCreate = () => ($<HTMLButtonElement>('createBtn').disabled = !($<HTMLInputElement>('photos').files?.length && $<HTMLInputElement>('consent').checked));
$('photos').addEventListener('change', () => {
  const n = $<HTMLInputElement>('photos').files?.length ?? 0;
  $('photosLabel').textContent = n ? `Обрано фото: ${n}` : 'Обрати фото';
  updateCreate();
});
$('consent').addEventListener('change', updateCreate);

$('createBtn').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('createBtn');
  busy(btn, true);
  await idle();
  try {
    const { pages, report } = await readFiles($<HTMLInputElement>('photos').files!);
    showReport(report);
    if (!pages.length) return toast('Не вдалося розпізнати жодне фото. Подивіться підказки нижче.', true);
    data = await buildProfile(pages);
    saveLocal();
    await showProfile();
    toast('Почерк збережено');
  } catch (e) {
    console.error(e);
    toast('Щось пішло не так. Спробуйте інше фото.', true);
  } finally {
    busy(btn, false);
    updateCreate();
  }
});

$('morePhotos').addEventListener('change', async () => {
  const input = $<HTMLInputElement>('morePhotos');
  if (!input.files?.length || !data) return;
  try {
    const { pages, report } = await readFiles(input.files);
    showReport(report);
    if (pages.length) {
      data = await buildProfile(pages, data);
      saveLocal();
      await showProfile();
    }
  } finally {
    input.value = '';
  }
});

$('deleteBtn').addEventListener('click', async () => {
  if (!confirm('Видалити ваш почерк з цього браузера?')) return;
  data = null;
  loaded = null;
  saveLocal();
  $('previews').innerHTML = '';
  $('report').innerHTML = '';
  await showProfile();
  toast('Почерк видалено');
});

// --- крок 3: текст ---
const text = $<HTMLTextAreaElement>('text');
text.addEventListener('input', () => ($('count').textContent = String(text.value.length)));
$('size').addEventListener('input', () => ($('sizeOut').textContent = Number($<HTMLInputElement>('size').value).toFixed(1)));
$('mess').addEventListener('input', () => ($('messOut').textContent = String(Math.round(Number($<HTMLInputElement>('mess').value) * 100))));

const look = () => ({
  style: (document.querySelector('input[name=style]:checked') as HTMLInputElement).value as 'photo' | 'flat',
  surface: $<HTMLSelectElement>('surface').value as Surface,
});
const syncLook = () => ($('surfaceBox').hidden = look().style !== 'photo');
document.querySelectorAll('input[name=style]').forEach((r) => r.addEventListener('change', syncLook));
syncLook();

const options = () => ({
  paper: $<HTMLSelectElement>('paper').value as Paper,
  format: $<HTMLSelectElement>('format').value as PageFormat,
  ink: $<HTMLSelectElement>('ink').value as Ink,
  letterSize: Number($<HTMLInputElement>('size').value),
  messiness: Number($<HTMLInputElement>('mess').value),
  seed,
});

function note(missing: string[], truncated: boolean, pages: number, shown?: number) {
  const parts = [`Сторінок: ${pages}.`];
  if (missing.length) parts.push(`Немає у вашому почерку (пропущено): ${missing.join(' ')}`);
  if (truncated) parts.push('Текст задовгий — зроблено перші 20 сторінок.');
  if (shown && pages > shown) parts.push(`Попередній перегляд — перші ${shown}, у файлі будуть усі.`);
  const el = $('renderNote');
  el.textContent = parts.join(' ');
  el.className = 'hint' + (missing.length || truncated ? ' warn' : '');
}

async function produce(output: 'preview' | 'pdf' | 'images', btn: HTMLButtonElement) {
  if (!loaded) return;
  const value = text.value;
  if (!value.trim()) return toast('Спочатку вставте текст', true);
  if (value.length > MAX_TEXT) return toast(`Не більше ${MAX_TEXT} символів за раз`, true);
  busy(btn, true);
  await idle();
  try {
    const o = options();
    const l = look();
    const r = renderText(loaded, value, o);
    const pages = output === 'preview' ? r.pages.slice(0, 5) : r.pages;
    const photo = l.style === 'photo';
    const shots = [];
    for (let i = 0; i < pages.length; i++) {
      shots.push(photo ? photographPage(pages[i], { surface: l.surface, seed: seed + i, notebook: o.format === 'notebook' }) : pages[i]);
      await idle();
    }
    if (output === 'preview') {
      const box = $('previews');
      box.innerHTML = '';
      for (const c of shots) {
        const img = document.createElement('img');
        img.src = (c as unknown as HTMLCanvasElement).toDataURL('image/jpeg', 0.82);
        img.alt = 'Сторінка';
        box.append(img);
      }
      note(r.missing, r.truncated, r.pages.length, shots.length);
    } else if (output === 'pdf') {
      download(await pagesToPdf(shots, photo ? 'photo' : o.format), 'pocherk.pdf', 'application/pdf');
      note(r.missing, r.truncated, r.pages.length);
    } else {
      const jpgs = [];
      for (const c of shots) jpgs.push(new Uint8Array(await c.encode('jpeg', photo ? 86 : 90)));
      if (jpgs.length === 1) download(jpgs[0], 'pocherk.jpg', 'image/jpeg');
      else {
        const files: Record<string, [Uint8Array, { level: 0 }]> = {};
        jpgs.forEach((b, i) => (files[`storinka-${i + 1}.jpg`] = [b, { level: 0 }]));
        download(zipSync(files), 'pocherk.zip', 'application/zip');
      }
      note(r.missing, r.truncated, r.pages.length);
    }
  } catch (e) {
    console.error(e);
    toast('Щось пішло не так. Спробуйте ще раз.', true);
  } finally {
    busy(btn, false);
  }
}

$('previewBtn').addEventListener('click', () => produce('preview', $<HTMLButtonElement>('previewBtn')));
$('shuffleBtn').addEventListener('click', () => {
  seed = 1 + Math.floor(Math.random() * 999_999);
  void produce('preview', $<HTMLButtonElement>('shuffleBtn'));
});
$('pdfBtn').addEventListener('click', () => produce('pdf', $<HTMLButtonElement>('pdfBtn')));
$('jpgBtn').addEventListener('click', () => produce('images', $<HTMLButtonElement>('jpgBtn')));

// --- крок 2б: літери з фото зошита ---
document.querySelectorAll<HTMLButtonElement>('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    document.querySelectorAll<HTMLButtonElement>('.tab').forEach((x) => {
      x.classList.toggle('active', x === t);
      $(x.dataset.tab!).hidden = x !== t;
    });
  }),
);

const nb = {
  gray: null as Gray | null,
  image: null as HTMLCanvasElement | null,
  sels: [] as Selection[],
  zoom: 1,
  drag: null as { x0: number; y0: number; x1: number; y1: number } | null,
  pending: null as Selection | null,
};
const nbCanvas = $<HTMLCanvasElement>('nbCanvas');
const ALL_CHIPS = [...LOWER, ...UPPER, ...DIGITS];

function nbScale(): number {
  const fit = Math.min(1, ($('viewer').clientWidth - 2) / (nb.gray?.w ?? 1));
  return fit * nb.zoom;
}
function nbDraw() {
  if (!nb.gray || !nb.image) return;
  const sc = nbScale();
  nbCanvas.width = Math.round(nb.gray.w * sc);
  nbCanvas.height = Math.round(nb.gray.h * sc);
  const ctx = nbCanvas.getContext('2d')!;
  ctx.drawImage(nb.image, 0, 0, nbCanvas.width, nbCanvas.height);
  ctx.lineWidth = 2;
  ctx.font = 'bold 14px system-ui, sans-serif';
  for (const s of nb.sels) {
    ctx.strokeStyle = '#1f9d55';
    ctx.strokeRect(s.x * sc, s.y * sc, s.w * sc, s.h * sc);
    ctx.fillStyle = '#1f9d55';
    ctx.fillRect(s.x * sc, s.y * sc - 18, 18, 18);
    ctx.fillStyle = '#fff';
    ctx.fillText(s.char, s.x * sc + 4, s.y * sc - 4);
  }
  const r = nb.pending ?? (nb.drag && { x: Math.min(nb.drag.x0, nb.drag.x1), y: Math.min(nb.drag.y0, nb.drag.y1), w: Math.abs(nb.drag.x1 - nb.drag.x0), h: Math.abs(nb.drag.y1 - nb.drag.y0) });
  if (r) {
    ctx.strokeStyle = '#2f6bff';
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(r.x * sc, r.y * sc, r.w * sc, r.h * sc);
    ctx.setLineDash([]);
  }
  $('zoomVal').textContent = `${Math.round(nb.zoom * 100)}%`;
}
function nbChips() {
  const count = new Map<string, number>();
  for (const s of nb.sels) count.set(s.char, (count.get(s.char) ?? 0) + 1);
  const box = $('chips');
  box.innerHTML = '';
  for (const ch of ALL_CHIPS) {
    const n = count.get(ch) ?? 0;
    const b = document.createElement('button');
    b.className = 'chip' + (n ? ' on' : '');
    b.textContent = ch;
    if (n) {
      const sup = document.createElement('sup');
      sup.textContent = String(n);
      b.append(sup);
      b.title = 'Натисніть, щоб прибрати останню рамку цієї літери';
      b.addEventListener('click', () => {
        const i = nb.sels.map((s) => s.char).lastIndexOf(ch);
        if (i >= 0) nb.sels.splice(i, 1);
        nbChips();
        nbDraw();
      });
    }
    box.append(b);
  }
  const lower = new Set(nb.sels.map((s) => s.char).filter((c) => LOWER.includes(c)));
  $('nbHint').textContent = nb.sels.length
    ? `Обведено: ${nb.sels.length}. Різних малих літер: ${lower.size} з ${LOWER.length}. Можна зберегти зараз і додати ще пізніше.`
    : 'Обведіть першу літеру на фото.';
  nbUpdateSave();
}
const nbUpdateSave = () => ($<HTMLButtonElement>('nbSave').disabled = !(nb.sels.length >= 3 && $<HTMLInputElement>('consent2').checked));
$('consent2').addEventListener('change', nbUpdateSave);

$('nbPhoto').addEventListener('change', async () => {
  const f = $<HTMLInputElement>('nbPhoto').files?.[0];
  if (!f) return;
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    nb.gray = await decodePhoto(bytes as never);
    const bmp = await createImageBitmap(new Blob([bytes]));
    const c = document.createElement('canvas');
    c.width = nb.gray.w;
    c.height = nb.gray.h;
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    nb.image = c;
    nb.sels = [];
    nb.zoom = 1;
    $('nbLabel').textContent = `Фото: ${f.name} (обрати інше)`;
    $('nbEditor').hidden = false;
    nbDraw();
    nbChips();
    if (nb.gray.w < 1500 && nb.gray.h < 1500) toast('Фото досить маленьке — літери вийдуть тонкими. Краще оригінал з камери.', true);
  } catch (e) {
    toast(e instanceof TemplateReadError ? e.message : 'Не вдалося відкрити фото', true);
  }
});

$('zoomIn').addEventListener('click', () => ((nb.zoom = Math.min(6, nb.zoom * 1.5)), nbDraw()));
$('zoomOut').addEventListener('click', () => ((nb.zoom = Math.max(0.5, nb.zoom / 1.5)), nbDraw()));
$('undoSel').addEventListener('click', () => (nb.sels.pop(), nbChips(), nbDraw()));
$('panMode').addEventListener('change', () => {
  const pan = $<HTMLInputElement>('panMode').checked;
  $('viewer').classList.toggle('pan', pan);
  nbCanvas.style.touchAction = pan ? 'auto' : 'none';
});
nbCanvas.style.touchAction = 'none';

const toImg = (e: PointerEvent) => {
  const r = nbCanvas.getBoundingClientRect();
  const sc = nbScale();
  return { x: (e.clientX - r.left) / sc, y: (e.clientY - r.top) / sc };
};
nbCanvas.addEventListener('pointerdown', (e) => {
  if ($<HTMLInputElement>('panMode').checked || !nb.gray) return;
  e.preventDefault();
  nbCanvas.setPointerCapture(e.pointerId);
  const p = toImg(e);
  nb.pending = null;
  $('selBar').hidden = true;
  nb.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
});
nbCanvas.addEventListener('pointermove', (e) => {
  if (!nb.drag) return;
  const p = toImg(e);
  nb.drag.x1 = p.x;
  nb.drag.y1 = p.y;
  nbDraw();
});
nbCanvas.addEventListener('pointerup', () => {
  const d = nb.drag;
  nb.drag = null;
  if (!d || !nb.gray) return;
  const sel: Selection = { char: '', x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) };
  if (sel.w < 4 || sel.h < 4) return nbDraw();
  const cut = cutSelection(nb.gray, sel);
  const th = $<HTMLCanvasElement>('selThumb');
  const tctx = th.getContext('2d')!;
  tctx.clearRect(0, 0, th.width, th.height);
  if (!cut) {
    toast('У рамці не знайдено чорнила — обведіть літеру ще раз', true);
    return nbDraw();
  }
  const img = tctx.createImageData(cut.w, cut.h);
  for (let i = 0; i < cut.alpha.length; i++) {
    img.data[i * 4 + 2] = 140;
    img.data[i * 4 + 3] = cut.alpha[i];
  }
  const tmp = document.createElement('canvas');
  tmp.width = cut.w;
  tmp.height = cut.h;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  const k = Math.min((th.width - 8) / cut.w, (th.height - 8) / cut.h);
  tctx.drawImage(tmp, (th.width - cut.w * k) / 2, (th.height - cut.h * k) / 2, cut.w * k, cut.h * k);
  nb.pending = sel;
  $('selBar').hidden = false;
  const input = $<HTMLInputElement>('selChar');
  input.value = '';
  input.focus();
  nbDraw();
});
function nbAccept() {
  const ch = $<HTMLInputElement>('selChar').value.trim();
  if (!nb.pending) return;
  if (!ch) return toast('Введіть літеру, яку ви обвели', true);
  nb.sels.push({ ...nb.pending, char: ch });
  nb.pending = null;
  $('selBar').hidden = true;
  nbChips();
  nbDraw();
}
function nbCancel() {
  nb.pending = null;
  $('selBar').hidden = true;
  nbDraw();
}
$('selOk').addEventListener('click', nbAccept);
$('selCancel').addEventListener('click', nbCancel);
$('selChar').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') nbAccept();
  if (e.key === 'Escape') nbCancel();
});
window.addEventListener('resize', () => nbDraw());

$('nbSave').addEventListener('click', async () => {
  if (!nb.gray || !nb.sels.length) return;
  const btn = $<HTMLButtonElement>('nbSave');
  busy(btn, true);
  await idle();
  try {
    const page = PHOTO_PAGE_BASE + (data?.pages.filter((p) => p >= PHOTO_PAGE_BASE).length ?? 0);
    const { result, skipped } = lettersFromPhoto(nb.gray, nb.sels, page, data?.xHeight ?? 5);
    if (!result.glyphs.length) return toast('У рамках не знайдено літер', true);
    data = await buildProfile([result], data ?? undefined);
    saveLocal();
    await showProfile();
    nb.sels = [];
    nbChips();
    nbDraw();
    toast(`Збережено літер: ${result.glyphs.length}` + (skipped.length ? `, пропущено порожніх рамок: ${skipped.length}` : ''));
  } catch (e) {
    console.error(e);
    toast('Не вдалося зберегти літери', true);
  } finally {
    busy(btn, false);
    nbUpdateSave();
  }
});

// --- старт ---
try {
  data = JSON.parse(localStorage.getItem(KEY) || 'null') as HandProfileData | null;
} catch {
  data = null;
}
void showProfile().catch((e) => {
  console.error(e);
  data = null;
  saveLocal();
  void showProfile();
});
