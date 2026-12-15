import { initializeApp, getDatabase, ref, onValue, update, push, connectDatabaseEmulator } from './vendor/firebase.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ---------- Конфигурация базы ----------
if (params.get('db')) {
  localStorage.setItem('dbUrl', params.get('db'));
  history.replaceState(null, '', location.pathname);
}
const dbUrl = localStorage.getItem('dbUrl') || window.DB_URL || '';
const emu = params.get('emu'); // только для тестов: ?emu=127.0.0.1:9000&ns=test

let db = null;
if (emu) {
  const [host, port] = emu.split(':');
  const ns = params.get('ns') || 'test';
  db = getDatabase(initializeApp({ databaseURL: `http://${host}:${port}?ns=${ns}` }));
  connectDatabaseEmulator(db, host, +port);
} else if (dbUrl) {
  db = getDatabase(initializeApp({ databaseURL: dbUrl }));
}

// ---------- Состояние ----------
let cats = {};      // id -> {name, order}
let prods = {};     // id -> {name, cats:{id:true}, active, checked, note, checkedAt}
let settings = {};  // {geminiKey}
const cache = JSON.parse(localStorage.getItem('cache') || '{}');
if (cache.cats) cats = cache.cats;
if (cache.prods) prods = cache.prods;

const DEFAULT_CATS = ['Овощи', 'Фрукты', 'Бакалея', 'Заморозка', 'Рыба', 'Мясо / кулинария', 'Другое', 'Приправы', 'Молочка', 'Хозтовары и косметика', 'Полезности', 'Напитки'];
const coll = new Intl.Collator('ru', { sensitivity: 'base' });
const norm = s => s.trim().toLowerCase().replace(/ё/g, 'е');
const write = upd => db && update(ref(db), upd).catch(e => alert('Ошибка записи: ' + e.message));
const newId = () => push(ref(db, 'products')).key;

function saveCache() {
  localStorage.setItem('cache', JSON.stringify({ cats, prods }));
}

if (db) {
  onValue(ref(db, '.info/connected'), s => $('conn').classList.toggle('on', !!s.val()));
  let seeded = false;
  onValue(ref(db, 'categories'), s => {
    cats = s.val() || {};
    if (!s.exists() && !seeded) {
      seeded = true;
      const upd = {};
      DEFAULT_CATS.forEach((name, i) => upd[`categories/c${i + 1}`] = { name, order: i + 1 });
      write(upd);
    }
    saveCache(); render();
  });
  onValue(ref(db, 'products'), s => {
    prods = s.val() || {};
    saveCache(); render(); autoArchive();
  });
  onValue(ref(db, 'settings'), s => { settings = s.val() || {}; $('gemInput').value = settings.geminiKey || ''; });
}

// Купленное больше 12 часов назад само уходит из «В корзине»
let archivedOnce = false;
function autoArchive() {
  if (archivedOnce) return;
  archivedOnce = true;
  const old = Date.now() - 12 * 3600 * 1000;
  const upd = {};
  for (const [id, p] of Object.entries(prods))
    if (p.active && p.checked && (p.checkedAt || 0) < old) archiveUpd(upd, id);
  if (Object.keys(upd).length) write(upd);
}
function archiveUpd(upd, id) {
  upd[`products/${id}/active`] = false;
  upd[`products/${id}/checked`] = false;
  upd[`products/${id}/note`] = '';
}

// ---------- Отрисовка ----------
const sortedCats = () => Object.entries(cats).sort((a, b) => (a[1].order || 0) - (b[1].order || 0));
const byName = (a, b) => coll.compare(a[1].name, b[1].name);

function render() {
  const list = $('list');
  list.innerHTML = '';
  const todo = Object.entries(prods).filter(([, p]) => p.active && !p.checked);
  const groups = sortedCats().map(([cid, c]) => [c.name, todo.filter(([, p]) => p.cats && p.cats[cid])]);
  groups.push(['Прочее', todo.filter(([, p]) => !p.cats || !Object.keys(p.cats).some(c => cats[c]))]);
  for (const [name, items] of groups) {
    if (!items.length) continue;
    const h = document.createElement('h3');
    h.textContent = name;
    list.append(h);
    const ul = document.createElement('ul');
    ul.className = 'items';
    items.sort(byName).forEach(([id, p]) => ul.append(itemRow(id, p, false)));
    list.append(ul);
  }
  const done = Object.entries(prods).filter(([, p]) => p.active && p.checked).sort(byName);
  $('cartCount').textContent = done.length;
  $('cart').hidden = !done.length;
  const cl = $('cartList');
  cl.innerHTML = '';
  done.forEach(([id, p]) => cl.append(itemRow(id, p, true)));
  $('empty').hidden = !!(todo.length || done.length);
  if (!$('screenCats').hidden) renderCats();
}

function itemRow(id, p, checked) {
  const li = document.createElement('li');
  li.className = 'item' + (checked ? ' done' : '');
  li.innerHTML = `<span class="box"></span><span class="txt"><span class="name"></span><span class="note"></span></span><button class="edit" title="Изменить">✎</button>`;
  li.querySelector('.name').textContent = p.name;
  li.querySelector('.note').textContent = p.note || '';
  li.querySelector('.edit').onclick = e => { e.stopPropagation(); openEdit(id); };
  let timer, long = false;
  li.addEventListener('pointerdown', () => { long = false; timer = setTimeout(() => { long = true; openEdit(id); }, 550); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => li.addEventListener(ev, () => clearTimeout(timer)));
  li.addEventListener('contextmenu', e => e.preventDefault());
  li.onclick = () => {
    if (long) return;
    write({ [`products/${id}/checked`]: !checked, [`products/${id}/checkedAt`]: Date.now() });
  };
  return li;
}

// ---------- Добавление ----------
const input = $('addInput');
function findByName(name) {
  const n = norm(name);
  return Object.entries(prods).find(([, p]) => norm(p.name) === n);
}
function activate(id) {
  write({ [`products/${id}/active`]: true, [`products/${id}/checked`]: false });
}
input.addEventListener('input', renderSuggest);
input.addEventListener('focus', renderSuggest);
function renderSuggest() {
  const q = norm(input.value);
  const ul = $('suggest');
  ul.innerHTML = '';
  if (!q) return;
  const matches = Object.entries(prods)
    .filter(([, p]) => norm(p.name).includes(q))
    .sort((a, b) => (norm(b[1].name).startsWith(q) - norm(a[1].name).startsWith(q)) || byName(a, b))
    .slice(0, 8);
  for (const [id, p] of matches) {
    const li = document.createElement('li');
    const inList = p.active && !p.checked;
    li.textContent = p.name + (inList ? ' — уже в списке' : '');
    if (inList) li.className = 'muted';
    li.onclick = () => { activate(id); input.value = ''; ul.innerHTML = ''; input.focus(); };
    ul.append(li);
  }
}
$('addForm').onsubmit = e => {
  e.preventDefault();
  const name = input.value.trim();
  if (!name) return;
  const found = findByName(name);
  input.value = '';
  $('suggest').innerHTML = '';
  if (found) { activate(found[0]); return; }
  openEdit(null, name);
};

// ---------- Редактирование товара ----------
let editId = null, editCats = {};
function openEdit(id, name = '') {
  if (!db) return;
  editId = id;
  const p = id ? prods[id] : { name, cats: {}, note: '' };
  $('edName').value = p.name;
  $('edNote').value = p.note || '';
  editCats = { ...(p.cats || {}) };
  renderChips();
  $('edHide').hidden = $('edDelete').hidden = !id;
  $('sheet').hidden = false;
  (id ? $('edNote') : $('edNote')).focus();
}
function renderChips() {
  const box = $('edCats');
  box.innerHTML = '';
  for (const [cid, c] of sortedCats()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (editCats[cid] ? ' on' : '');
    b.textContent = c.name;
    b.onclick = () => { if (editCats[cid]) delete editCats[cid]; else editCats[cid] = true; renderChips(); };
    box.append(b);
  }
}
const closeSheet = () => { $('sheet').hidden = true; };
$('edCancel').onclick = closeSheet;
$('sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
$('editForm').onsubmit = e => {
  e.preventDefault();
  const name = $('edName').value.trim();
  if (!name) return;
  const id = editId || newId();
  const base = editId ? {} : { [`products/${id}/active`]: true, [`products/${id}/checked`]: false };
  write({
    ...base,
    [`products/${id}/name`]: name,
    [`products/${id}/note`]: $('edNote').value.trim(),
    [`products/${id}/cats`]: Object.keys(editCats).length ? editCats : null,
  });
  closeSheet();
};
$('edHide').onclick = () => { const u = {}; archiveUpd(u, editId); write(u); closeSheet(); };
$('edDelete').onclick = () => {
  if (confirm('Удалить «' + prods[editId].name + '» из каталога насовсем?')) write({ [`products/${editId}`]: null });
  closeSheet();
};

// ---------- Корзина ----------
$('cartToggle').onclick = () => {
  const cl = $('cartList');
  cl.hidden = !cl.hidden;
  $('cartToggle').firstChild.textContent = (cl.hidden ? '▸' : '▾') + ' В корзине (';
};
$('cartClear').onclick = () => {
  const upd = {};
  for (const [id, p] of Object.entries(prods)) if (p.active && p.checked) archiveUpd(upd, id);
  write(upd);
};

// ---------- Категории ----------
function renderCats() {
  const ul = $('catList');
  ul.innerHTML = '';
  const list = sortedCats();
  list.forEach(([cid, c], i) => {
    const li = document.createElement('li');
    li.innerHTML = `<input class="cname"><button class="up">↑</button><button class="down">↓</button><button class="del">✕</button>`;
    const inp = li.querySelector('.cname');
    inp.value = c.name;
    inp.onchange = () => inp.value.trim() && write({ [`categories/${cid}/name`]: inp.value.trim() });
    const swap = j => {
      if (j < 0 || j >= list.length) return;
      // нормализуем порядок 1..n и меняем местами
      const upd = {};
      const ids = list.map(x => x[0]);
      [ids[i], ids[j]] = [ids[j], ids[i]];
      ids.forEach((id, k) => upd[`categories/${id}/order`] = k + 1);
      write(upd);
    };
    li.querySelector('.up').onclick = () => swap(i - 1);
    li.querySelector('.down').onclick = () => swap(i + 1);
    li.querySelector('.del').onclick = () => {
      if (!confirm('Удалить категорию «' + c.name + '»? Товары останутся.')) return;
      const upd = { [`categories/${cid}`]: null };
      for (const [pid, p] of Object.entries(prods)) if (p.cats && p.cats[cid]) upd[`products/${pid}/cats/${cid}`] = null;
      write(upd);
    };
    ul.append(li);
  });
}
$('catForm').onsubmit = e => {
  e.preventDefault();
  const name = $('catInput').value.trim();
  if (!name || !db) return;
  const max = Math.max(0, ...Object.values(cats).map(c => c.order || 0));
  write({ [`categories/${push(ref(db, 'categories')).key}`]: { name, order: max + 1 } });
  $('catInput').value = '';
};

// ---------- Экраны ----------
function show(screen) {
  for (const s of ['screenList', 'screenCats', 'screenSettings']) $(s).hidden = s !== screen;
  if (screen === 'screenCats') renderCats();
}
$('btnCats').onclick = () => show('screenCats');
$('btnSettings').onclick = () => show('screenSettings');
document.querySelectorAll('.back').forEach(b => b.onclick = () => show('screenList'));

// ---------- Настройки ----------
$('dbInput').value = dbUrl;
$('dbSave').onclick = () => {
  const v = $('dbInput').value.trim().replace(/\/+$/, '');
  if (!/^https:\/\/.+(firebaseio\.com|firebasedatabase\.app)$/.test(v)) return alert('Это не похоже на адрес Realtime Database');
  localStorage.setItem('dbUrl', v);
  localStorage.removeItem('cache');
  location.reload();
};
if (dbUrl) {
  $('shareBox').hidden = false;
  $('shareLink').value = location.origin + location.pathname + '?db=' + encodeURIComponent(dbUrl);
}
$('shareCopy').onclick = () => {
  const v = $('shareLink').value;
  if (navigator.share) navigator.share({ url: v }).catch(() => {});
  else navigator.clipboard.writeText(v);
};
$('gemSave').onclick = () => write({ 'settings/geminiKey': $('gemInput').value.trim() || null });
if (!db) show('screenSettings');

// ---------- Голосовой ввод ----------
let rec = null, chunks = [], tick = null, results = [];
const vShow = part => ['vRec', 'vWait', 'vRes'].forEach(x => $(x).hidden = x !== part);
const vErr = msg => { $('vErr').hidden = !msg; $('vErr').textContent = msg || ''; };
function vClose() {
  if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); }
  rec?.stream.getTracks().forEach(t => t.stop());
  clearInterval(tick);
  $('voice').hidden = true;
}
$('micBtn').onclick = async () => {
  if (!db) return;
  if (!settings.geminiKey) { alert('Сначала добавь ключ Gemini в настройках ⚙'); return show('screenSettings'); }
  vErr(''); vShow('vRec'); $('voice').hidden = false;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    rec = new MediaRecorder(stream);
    chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); parseAudio(new Blob(chunks, { type: rec.mimeType })); };
    rec.start();
    const t0 = Date.now();
    $('vTimer').textContent = '0:00';
    tick = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      $('vTimer').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (s >= 300) $('vStop').click();
    }, 500);
  } catch (e) { vErr('Нет доступа к микрофону: ' + e.message); }
};
$('vStop').onclick = () => { clearInterval(tick); vShow('vWait'); rec.stop(); };
$('vCancel').onclick = $('vClose').onclick = vClose;

async function parseAudio(blob) {
  try {
    const b64 = await new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(r.result.split(',')[1]);
      r.onerror = fail;
      r.readAsDataURL(blob);
    });
    const mime = (blob.type || 'audio/webm').split(';')[0];
    results = await askGemini([{ inline_data: { mime_type: mime, data: b64 } }]);
    showResults();
  } catch (e) { vShow('vRes'); $('vList').innerHTML = ''; vErr('Не получилось: ' + e.message); }
}

async function askGemini(parts) {
  const catNames = sortedCats().map(([, c]) => c.name);
  const known = Object.values(prods).map(p => p.name);
  const prompt = `Это голосовая запись: человек перечисляет, что купить в магазине (русский, возможны польские названия и марки).
Верни список товаров. Для каждого:
- name: короткое название товара в именительном падеже, с большой буквы. Если товар уже есть в каталоге — используй ТОЧНО название из каталога.
- note: уточнение (количество, объём, марка, «только …»), иначе пустая строка.
- categories: подходящие категории ТОЛЬКО из списка категорий (можно несколько или ни одной).
Не добавляй ничего, чего не было сказано. Если человек передумал («нет, не надо молока») — не включай.
Категории: ${JSON.stringify(catNames)}
Каталог: ${JSON.stringify(known)}`;
  const body = {
    contents: [{ parts: [{ text: prompt }, ...parts] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: { name: { type: 'STRING' }, note: { type: 'STRING' }, categories: { type: 'ARRAY', items: { type: 'STRING' } } },
          required: ['name'],
        },
      },
    },
  };
  let lastErr;
  for (const model of ['gemini-flash-latest', 'gemini-2.5-flash']) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.geminiKey },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (r.ok) return JSON.parse(j.candidates[0].content.parts[0].text);
    lastErr = new Error(j.error?.message || r.status);
    if (r.status !== 404) break;
  }
  throw lastErr;
}

function showResults() {
  vShow('vRes');
  const ul = $('vList');
  ul.innerHTML = '';
  if (!results.length) vErr('Ничего не распознал, попробуй ещё раз.');
  results.forEach((it, i) => {
    it.on = true;
    const li = document.createElement('li');
    li.innerHTML = `<label><input type="checkbox" checked> <b></b> <span class="note"></span> <small></small></label>`;
    li.querySelector('b').textContent = it.name;
    li.querySelector('.note').textContent = it.note || '';
    li.querySelector('small').textContent = (it.categories || []).join(', ');
    li.querySelector('input').onchange = e => results[i].on = e.target.checked;
    ul.append(li);
  });
}
$('vAdd').onclick = () => {
  const catByName = Object.fromEntries(Object.entries(cats).map(([id, c]) => [norm(c.name), id]));
  const upd = {};
  for (const it of results) {
    if (!it.on || !it.name?.trim()) continue;
    const found = findByName(it.name);
    const id = found ? found[0] : newId();
    upd[`products/${id}/active`] = true;
    upd[`products/${id}/checked`] = false;
    upd[`products/${id}/note`] = (it.note || '').trim();
    if (!found) {
      upd[`products/${id}/name`] = it.name.trim();
      const c = {};
      (it.categories || []).forEach(n => { const cid = catByName[norm(n)]; if (cid) c[cid] = true; });
      if (Object.keys(c).length) upd[`products/${id}/cats`] = c;
    }
  }
  write(upd);
  vClose();
};

render();
if ('serviceWorker' in navigator && !emu) navigator.serviceWorker.register('sw.js');
