// Сайт «Ваш почерк» целиком в браузере (GitHub Pages): фото и почерк никуда не отправляются.
import { REQUIRED_PAGES } from '../src/handwriting/charset';
import { decodePhoto, readTemplatePage, TemplateReadError, type PageResult } from '../src/handwriting/extract';
import { photographPage, type Surface } from '../src/handwriting/photo';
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
  const pages = data.pages.map((p) => p + 1);
  const need = [...Array(REQUIRED_PAGES).keys()].map((p) => p + 1).filter((p) => !pages.includes(p));
  const st = $('profileStatus');
  st.className = 'status' + (need.length || data.missing.length ? ' partial' : '');
  let msg = `Почерк збережено у цьому браузері: ${data.glyphs.length} літер, сторінки ${pages.join(', ')}.`;
  if (need.length) msg += ` Додайте ще сторінку ${need.join(' і ')} шаблону.`;
  if (data.missing.length) msg += ` Не заповнено: ${data.missing.slice(0, 30).join(' ')}${data.missing.length > 30 ? '…' : ''}`;
  if (!pages.includes(3)) msg += ' Латиниця (сторінка 3) — за бажанням.';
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
