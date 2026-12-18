'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const KEY = 'studywrite.hand';
  let profile = null; // {id, token}
  let seed = 1;
  let alphabetUrl = null;

  const toast = (msg, err = false) => {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (err ? ' err' : '');
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.hidden = true), err ? 6000 : 3500);
  };
  const busy = (btn, on) => {
    btn.classList.toggle('busy', on);
    btn.disabled = on;
  };
  const save = () => (profile ? localStorage.setItem(KEY, JSON.stringify(profile)) : localStorage.removeItem(KEY));

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (profile) headers['X-Profile-Token'] = profile.token;
    const res = await fetch('/api' + path, { ...opts, headers });
    if (!res.ok && res.status !== 422) {
      let msg = 'Помилка ' + res.status;
      try { msg = (await res.json()).error || msg; } catch {}
      const e = new Error(msg);
      e.status = res.status;
      throw e;
    }
    return res;
  }

  function showReport(list) {
    const ul = $('report');
    ul.innerHTML = '';
    for (const r of list || []) {
      const li = document.createElement('li');
      const name = document.createElement('b');
      name.textContent = r.file + ': ';
      const span = document.createElement('span');
      span.className = r.ok ? 'ok' : 'bad';
      span.textContent = r.ok
        ? `сторінка ${r.page}, розпізнано літер: ${r.letters}` + (r.empty ? `, порожніх клітинок: ${r.empty}` : '')
        : r.error;
      li.append(name, span);
      ul.append(li);
    }
  }

  async function loadAlphabet() {
    try {
      const res = await api(`/profiles/${profile.id}/alphabet.png`);
      if (alphabetUrl) URL.revokeObjectURL(alphabetUrl);
      alphabetUrl = URL.createObjectURL(await res.blob());
      $('alphabetImg').src = alphabetUrl;
    } catch {}
  }

  function showProfile(info) {
    $('noProfile').hidden = !!info;
    $('hasProfile').hidden = !info;
    ['previewBtn', 'shuffleBtn', 'pdfBtn', 'jpgBtn'].forEach((id) => ($(id).disabled = !info));
    $('step3').classList.toggle('disabled', !info);
    if (!info) return;
    const st = $('profileStatus');
    const need = [1, 2].filter((p) => !info.pages.includes(p));
    st.className = 'status' + (need.length || info.missing.length ? ' partial' : '');
    let msg = `Почерк збережено: ${info.glyphCount} літер, сторінки ${info.pages.join(', ')}.`;
    if (need.length) msg += ` Додайте ще сторінку ${need.join(' і ')} шаблону.`;
    if (info.missing.length) msg += ` Не заповнено: ${info.missing.slice(0, 30).join(' ')}${info.missing.length > 30 ? '…' : ''}`;
    if (!info.pages.includes(3)) msg += ' Латиниця (сторінка 3) — за бажанням.';
    st.textContent = msg;
    loadAlphabet();
  }

  // --- крок 2: створення почерку ---
  const updateCreate = () => ($('createBtn').disabled = !($('photos').files.length && $('consent').checked));
  $('photos').addEventListener('change', () => {
    const n = $('photos').files.length;
    $('photosLabel').textContent = n ? `Обрано фото: ${n}` : 'Обрати фото';
    updateCreate();
  });
  $('consent').addEventListener('change', updateCreate);

  const form = (files, extra = {}) => {
    const fd = new FormData();
    [...files].slice(0, 3).forEach((f) => fd.append('photos', f));
    Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
    return fd;
  };

  $('createBtn').addEventListener('click', async () => {
    const btn = $('createBtn');
    busy(btn, true);
    try {
      const res = await api('/profiles', { method: 'POST', body: form($('photos').files, { consent: 'true' }) });
      const data = await res.json();
      showReport(data.report);
      if (!data.info) return toast('Не вдалося розпізнати жодне фото. Подивіться підказки нижче.', true);
      profile = { id: data.info.id, token: data.token };
      save();
      showProfile(data.info);
      toast('Почерк збережено');
    } catch (e) {
      toast(e.message, true);
    } finally {
      busy(btn, false);
      updateCreate();
    }
  });

  $('morePhotos').addEventListener('change', async () => {
    const files = $('morePhotos').files;
    if (!files.length) return;
    try {
      const res = await api(`/profiles/${profile.id}/pages`, { method: 'POST', body: form(files) });
      const data = await res.json();
      showReport(data.report);
      showProfile(data.info);
    } catch (e) {
      toast(e.message, true);
    } finally {
      $('morePhotos').value = '';
    }
  });

  $('deleteBtn').addEventListener('click', async () => {
    if (!confirm('Видалити ваш почерк з сервера? Відновити буде неможливо.')) return;
    try {
      await api(`/profiles/${profile.id}`, { method: 'DELETE' });
    } catch (e) {
      if (e.status !== 404) return toast(e.message, true);
    }
    profile = null;
    save();
    $('previews').innerHTML = '';
    $('report').innerHTML = '';
    showProfile(null);
    toast('Почерк видалено');
  });

  // --- крок 3: текст ---
  $('text').addEventListener('input', () => ($('count').textContent = $('text').value.length));
  $('size').addEventListener('input', () => ($('sizeOut').textContent = Number($('size').value).toFixed(1)));
  $('mess').addEventListener('input', () => ($('messOut').textContent = Math.round($('mess').value * 100)));

  const look = () => ({
    style: document.querySelector('input[name=style]:checked').value,
    surface: $('surface').value,
  });
  const syncLook = () => ($('surfaceBox').hidden = look().style !== 'photo');
  document.querySelectorAll('input[name=style]').forEach((r) => r.addEventListener('change', syncLook));
  syncLook();

  const options = () => ({
    paper: $('paper').value,
    format: $('format').value,
    ink: $('ink').value,
    letterSize: Number($('size').value),
    messiness: Number($('mess').value),
    seed,
  });

  function note(missing, truncated, pages) {
    const el = $('renderNote');
    const parts = [];
    if (pages) parts.push(`Сторінок: ${pages}.`);
    if (missing) parts.push(`Немає у вашому почерку (пропущено): ${missing}`);
    if (truncated === 'true' || truncated === true) parts.push('Текст задовгий — показано перші 20 сторінок.');
    el.textContent = parts.join(' ');
    el.className = 'hint' + (missing || truncated === true || truncated === 'true' ? ' warn' : '');
  }

  async function preview(btn) {
    if (!$('text').value.trim()) return toast('Спочатку вставте текст', true);
    busy(btn, true);
    try {
      const res = await api(`/profiles/${profile.id}/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: $('text').value, output: 'preview', options: options(), look: look() }),
      });
      const data = await res.json();
      const box = $('previews');
      box.innerHTML = '';
      data.previews.forEach((src, i) => {
        const img = document.createElement('img');
        img.src = src;
        img.alt = `Сторінка ${i + 1}`;
        box.append(img);
      });
      note(data.missing.join(' '), data.truncated, data.pages);
      if (data.pages > data.previews.length) $('renderNote').textContent += ` Попередній перегляд — перші ${data.previews.length}, у PDF будуть усі.`;
    } catch (e) {
      handleAuthError(e);
    } finally {
      busy(btn, false);
    }
  }

  function handleAuthError(e) {
    if (e.status === 404) {
      profile = null;
      save();
      showProfile(null);
      return toast('Почерк не знайдено — завантажте фото шаблону ще раз', true);
    }
    toast(e.message, true);
  }

  $('previewBtn').addEventListener('click', () => preview($('previewBtn')));
  $('shuffleBtn').addEventListener('click', () => {
    seed = 1 + Math.floor(Math.random() * 999999);
    preview($('shuffleBtn'));
  });
  async function download(btn, output) {
    if (!$('text').value.trim()) return toast('Спочатку вставте текст', true);
    busy(btn, true);
    try {
      const res = await api(`/profiles/${profile.id}/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: $('text').value, output, options: options(), look: look() }),
      });
      note(decodeURIComponent(res.headers.get('X-Missing-Chars') || ''), res.headers.get('X-Truncated'));
      const type = res.headers.get('Content-Type') || '';
      const name = type.includes('pdf') ? 'pocherk.pdf' : type.includes('zip') ? 'pocherk.zip' : 'pocherk.jpg';
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      handleAuthError(e);
    } finally {
      busy(btn, false);
    }
  }
  $('pdfBtn').addEventListener('click', () => download($('pdfBtn'), 'pdf'));
  $('jpgBtn').addEventListener('click', () => download($('jpgBtn'), 'images'));

  // --- старт ---
  try { profile = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { profile = null; }
  if (profile && profile.id && profile.token) {
    api(`/profiles/${profile.id}`)
      .then((r) => r.json())
      .then(showProfile)
      .catch((e) => (e.status === 404 ? (profile = null, save(), showProfile(null)) : showProfile(null)));
  } else {
    profile = null;
    showProfile(null);
  }
})();
