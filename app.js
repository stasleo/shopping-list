import { initializeApp, getDatabase, ref, onValue, update, push, connectDatabaseEmulator } from './vendor/firebase.js';
import { catStyle, prodIcon, iconHtml, ICON_GROUPS } from './icons.js';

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
let revealId = null; // товар, который вернули кнопкой «Отменить»
let prods = {};     // id -> {name, cats:{id:true}, active, checked, later, note, checkedAt}
let settings = {};  // {geminiKey}
const cache = JSON.parse(localStorage.getItem('cache') || '{}');
if (cache.cats) cats = cache.cats;
if (cache.prods) prods = cache.prods;

const DEFAULT_CATS = ['Овощи', 'Фрукты', 'Бакалея', 'Заморозка', 'Рыба', 'Мясо / кулинария', 'Другое', 'Приправы', 'Молочка', 'Хозтовары и косметика', 'Полезности', 'Напитки'];
const coll = new Intl.Collator('ru', { sensitivity: 'base' });
const norm = s => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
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
  upd[`products/${id}/later`] = null;
  upd[`products/${id}/note`] = '';
}

// ---------- Отрисовка ----------
// Товар в списке — в одном из трёх мест: сам список, «Отложено», «В корзине»
const inCart = p => !!(p.active && p.checked);
const isLater = p => !!(p.active && !p.checked && p.later);
const inList = p => !!(p.active && !p.checked && !p.later);
const sortedCats = () => Object.entries(cats).sort((a, b) => (a[1].order || 0) - (b[1].order || 0));
const byName = (a, b) => coll.compare(a[1].name, b[1].name);
const OTHER = { name: 'Прочее', color: '#9e9e9e', icon: 'memo' };

// Группы [{cid, name, color, icon, items}] в порядке категорий; товар с несколькими категориями попадает в каждую
function groupByCat(entries) {
  const groups = sortedCats().map(([cid, c], i) => ({ cid, name: c.name, ...catStyle(c, i), items: entries.filter(([, p]) => p.cats && p.cats[cid]) }));
  groups.push({ cid: '', ...OTHER, items: entries.filter(([, p]) => !p.cats || !Object.keys(p.cats).some(c => cats[c])) });
  return groups.filter(g => g.items.length);
}
function firstStyle(p) {
  const list = sortedCats();
  const i = list.findIndex(([cid]) => p.cats && p.cats[cid]);
  return i < 0 ? OTHER : catStyle(list[i][1], i);
}
// Карточка категории: заголовок + список; возвращает [section, ul]
function groupCard(g) {
  const sec = document.createElement('section');
  sec.className = 'group';
  sec.style.setProperty('--c', g.color);
  sec.innerHTML = '<h3><span class="cico"></span><span class="cname"></span><span class="cnt"></span></h3><ul class="items"></ul>';
  sec.querySelector('.cico').innerHTML = iconHtml(g.icon);
  sec.querySelector('.cname').textContent = g.name;
  sec.querySelector('.cnt').textContent = g.items.length;
  return [sec, sec.querySelector('ul')];
}

function render() {
  const list = $('list');
  list.innerHTML = '';
  const todo = Object.entries(prods).filter(([, p]) => inList(p));
  for (const g of groupByCat(todo)) {
    const [sec, ul] = groupCard(g);
    g.items.sort(byName).forEach(([id, p]) => ul.append(itemRow(id, p, g)));
    list.append(sec);
  }
  const later = renderBlock('later', isLater);
  const done = renderBlock('cart', inCart);
  $('empty').hidden = !!(todo.length || later || done);
  $('badge').textContent = todo.length || '';
  if (!$('tabProducts').hidden) renderProducts();
  if (!$('tabSettings').hidden && !document.activeElement?.matches?.('#catList input:not([type=color])')) renderCats();
}

// Сворачиваемый блок внизу списка; возвращает число товаров в нём
function renderBlock(name, test) {
  const items = Object.entries(prods).filter(([, p]) => test(p)).sort(byName);
  $(name + 'Count').textContent = items.length;
  $(name).hidden = !items.length;
  $(name + 'List').replaceChildren(...items.map(([id, p]) => itemRow(id, p, firstStyle(p))));
  return items.length;
}

function rowBase(id, p, style) {
  const li = document.createElement('li');
  li.className = 'item';
  li.style.setProperty('--c', style.color);
  li.innerHTML = `<span class="pico"></span><span class="txt"><span class="name"></span><span class="note"></span></span><span class="mark"></span><button class="edit" title="Изменить">✎</button>`;
  li.querySelector('.pico').innerHTML = iconHtml(prodIcon(p) || style.icon);
  li.querySelector('.name').textContent = p.name;
  li.querySelector('.note').textContent = p.note || '';
  li.querySelector('.edit').onclick = e => { e.stopPropagation(); openEdit(id); };
  let timer, long = false;
  li.addEventListener('pointerdown', () => { long = false; timer = setTimeout(() => { long = true; openEdit(id); }, 550); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => li.addEventListener(ev, () => clearTimeout(timer)));
  li.addEventListener('contextmenu', e => e.preventDefault());
  li.isLong = () => long;
  li.cancelLong = () => clearTimeout(timer);
  return li;
}

function itemRow(id, p, style) {
  const li = rowBase(id, p, style);
  const checked = inCart(p), later = isLater(p);
  if (checked) li.classList.add('done');
  // После «Отменить» строка выезжает обратно (обратная анимация)
  if (revealId === id) {
    li.style.overflow = 'hidden';
    requestAnimationFrame(() => li.animate([
      { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0, transform: 'translateX(40px)' },
      { height: li.offsetHeight + 'px', opacity: 1, transform: 'none' },
    ], { duration: 300, easing: 'ease-out' }).finished.then(() => li.style.overflow = ''));
    queueMicrotask(() => revealId = null);
  }
  if (later) li.querySelector('.mark').textContent = '↩';
  else li.querySelector('.mark').className = 'box';
  if (inList(p)) swipeToLater(li, id, p);
  li.onclick = () => {
    if (li.isLong() || li.leaving) return;
    li.leaving = true;
    li.classList.toggle('done', !checked && !later);
    // Плавно уезжает и схлопывается, потом пишем в базу
    li.style.overflow = 'hidden';
    li.animate([
      { height: li.offsetHeight + 'px', opacity: 1, transform: 'none' },
      { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0, transform: 'translateX(40px)' },
    ], { duration: 300, delay: 150, easing: 'ease-in', fill: 'forwards' });
    setTimeout(() => {
      if (later) {
        write({ [`products/${id}/later`]: null });
        return showUndo(`«${p.name}» вернули в список`, id, { [`products/${id}/later`]: true });
      }
      write({ [`products/${id}/checked`]: !checked, [`products/${id}/checkedAt`]: Date.now() });
      showUndo(`«${p.name}» ${checked ? 'вернули в список' : 'в корзине'}`, id, { [`products/${id}/checked`]: checked });
    }, 450);
  };
  return li;
}

// Свайп влево по строке списка — отложить товар
function swipeToLater(li, id, p) {
  let x0, y0, dx = 0, swiping = false;
  li.classList.add('swipe');
  li.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; dx = 0; swiping = false; });
  li.addEventListener('pointermove', e => {
    if (x0 == null || li.leaving || li.isLong()) return;
    dx = Math.min(0, e.clientX - x0);
    if (!swiping) {
      if (dx > -10 || -dx < Math.abs(e.clientY - y0)) return;
      swiping = true;
      li.cancelLong();
      li.setPointerCapture(e.pointerId);
    }
    li.style.transform = `translateX(${dx}px)`;
  });
  const end = e => {
    x0 = null;
    if (!swiping || li.leaving) return;
    const from = li.style.transform;
    li.style.transform = '';
    if (e.type === 'pointercancel' || dx > -90) return li.animate([{ transform: from }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
    li.leaving = true;
    const h = li.offsetHeight + 'px', gone = 'translateX(-100%)';
    li.animate([
      { transform: from, height: h, minHeight: h },
      { transform: gone, height: h, minHeight: h, offset: .5 },
      { transform: gone, height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px' },
    ], { duration: 350, easing: 'ease-out', fill: 'forwards' });
    setTimeout(() => {
      write({ [`products/${id}/later`]: true });
      showUndo(`«${p.name}» в «Отложено»`, id, { [`products/${id}/later`]: null });
    }, 350);
  };
  li.addEventListener('pointerup', end);
  li.addEventListener('pointercancel', end);
  // После свайпа касание не должно сработать как «купить» или ✎
  li.addEventListener('click', e => { if (swiping) e.stopImmediatePropagation(); }, true);
}

// Плашка «Отменить» внизу экрана, 5 секунд
let undoTimer;
function showUndo(text, id, upd) {
  const t = $('toast');
  t.querySelector('span').textContent = text;
  t.querySelector('button').hidden = !upd;
  t.querySelector('button').onclick = () => { revealId = id; write(upd); t.hidden = true; };
  t.hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => t.hidden = true, 5000);
}

// ---------- Вкладка «Продукты» ----------
function renderProducts() {
  const q = norm($('prodSearch').value);
  const box = $('prodList');
  const y = window.scrollY;
  box.innerHTML = '';
  const all = Object.entries(prods).filter(([, p]) => !q || norm(p.name).includes(q));
  for (const g of groupByCat(all)) {
    const [sec, ul] = groupCard(g);
    g.items.sort(byName).forEach(([id, p]) => {
      const li = rowBase(id, p, g);
      const sel = inList(p);
      li.classList.add('prod');
      if (sel) li.classList.add('sel');
      const m = li.querySelector('.mark');
      m.className = 'mark' + (sel ? ' on' : '');
      m.textContent = sel ? '✓' : inCart(p) ? '🛒' : isLater(p) ? '🕒' : '';
      li.onclick = () => {
        if (li.isLong()) return;
        if (sel) { const u = {}; archiveUpd(u, id); write(u); }
        else activate(id);
      };
      ul.append(li);
    });
    box.append(sec);
  }
  if (!all.length) box.innerHTML = '<p class="hint">Ничего не найдено. Нажми +, чтобы создать продукт.</p>';
  $('catBtn').hidden = !all.length;
  window.scrollTo(0, y);
}
// Кнопка «Категории»: сетка всех категорий, тап — переход к выбранной
$('catBtn').onclick = () => {
  const secs = [...$('prodList').querySelectorAll('.group')];
  const cur = Math.max(0, secs.findLastIndex(s => s.getBoundingClientRect().top < 150));
  $('catGrid').replaceChildren(...secs.map((sec, i) => {
    const b = document.createElement('button');
    b.style.setProperty('--c', sec.style.getPropertyValue('--c'));
    b.classList.toggle('on', i === cur);
    b.append(sec.querySelector('.cico').cloneNode(true), sec.querySelector('.cname').textContent);
    b.onclick = () => { $('catSheet').hidden = true; $('prodList').children[i]?.scrollIntoView(); };
    return b;
  }));
  $('catSheet').hidden = false;
};
$('catSheet').onclick = e => { if (e.target.id === 'catSheet') $('catSheet').hidden = true; };
$('prodSearch').addEventListener('input', renderProducts);
$('prodForm').onsubmit = e => {
  e.preventDefault();
  const name = $('prodSearch').value.trim();
  const found = name && findByName(name);
  if (found) { $('prodSearch').value = ''; renderProducts(); return addExisting(found); }
  openEdit(null, name, false);
};

// ---------- Добавление ----------
const input = $('addInput');
function findByName(name) {
  const n = norm(name);
  return Object.entries(prods).find(([, p]) => norm(p.name) === n);
}
function activate(id) {
  write({ [`products/${id}/active`]: true, [`products/${id}/checked`]: false, [`products/${id}/later`]: null });
}
const catNames = p => sortedCats().filter(([cid]) => p.cats && p.cats[cid]).map(([, c]) => `«${c.name}»`).join(', ') || `«${OTHER.name}»`;
// Дубликат не создаём: говорим, где продукт уже есть, и сразу кладём его в список
function addExisting([id, p]) {
  const text = `«${p.name}» уже есть в категории ${catNames(p)}`;
  if (inList(p)) return showUndo(text + ' и уже в списке');
  const undo = { [`products/${id}/active`]: !!p.active, [`products/${id}/checked`]: !!p.checked, [`products/${id}/later`]: p.later || null };
  activate(id);
  showUndo(text + ' — добавлен в список', null, undo);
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
    li.innerHTML = '<span class="pico sm">' + iconHtml(prodIcon(p) || firstStyle(p).icon) + '</span><span></span>';
    li.lastChild.textContent = p.name + (inList(p) ? ' — уже в списке' : isLater(p) ? ' — в «Отложено»' : '');
    if (inList(p)) li.className = 'muted';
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
  if (found) return addExisting(found);
  openEdit(null, name);
};

// ---------- Редактирование товара ----------
let editId = null, editCats = {}, editActivate = true, editIcon = null;
function openEdit(id, name = '', addToList = true) {
  if (!db) return;
  editId = id;
  editActivate = addToList;
  const p = id ? prods[id] : { name, cats: {}, note: '' };
  $('edName').value = p.name;
  $('edNote').value = p.note || '';
  // У существующего продукта иконка не меняется при переименовании
  editIcon = id ? prodIcon(p) : null;
  edErr('');
  showEdPrev();
  editCats = { ...(p.cats || {}) };
  renderChips();
  $('edHide').hidden = !id || !p.active;
  $('edDelete').hidden = !id;
  $('sheet').hidden = false;
  (id ? $('edNote') : $('edName')).focus();
}
function showEdPrev() {
  $('edPrev').innerHTML = iconHtml(editIcon || prodIcon({ name: $('edName').value }) || 'shopping-cart');
}
const edErr = msg => { $('edErr').hidden = !msg; $('edErr').textContent = msg; };
$('edName').addEventListener('input', () => { edErr(''); showEdPrev(); });
// v = null — «Подобрать по названию»; если подобрать нечего, остаётся прежняя
$('edPrev').onclick = () => pickIcon(editIcon, v => {
  editIcon = v || (editId ? prodIcon({ name: $('edName').value }) || editIcon : null);
  showEdPrev();
});
function renderChips() {
  const box = $('edCats');
  box.innerHTML = '';
  sortedCats().forEach(([cid, c], i) => {
    const st = catStyle(c, i);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (editCats[cid] ? ' on' : '');
    b.style.setProperty('--c', st.color);
    b.innerHTML = '<span class="pico sm">' + iconHtml(st.icon) + '</span><span></span>';
    b.lastChild.textContent = c.name;
    b.onclick = () => { if (editCats[cid]) delete editCats[cid]; else editCats[cid] = true; edErr(''); renderChips(); };
    box.append(b);
  });
}
const closeSheet = () => { $('sheet').hidden = true; };
$('edCancel').onclick = closeSheet;
$('sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
$('editForm').onsubmit = e => {
  e.preventDefault();
  const name = $('edName').value.trim();
  if (!name) return;
  const dup = (!editId || norm(name) !== norm(prods[editId]?.name || '')) && findByName(name);
  if (dup && dup[0] !== editId) {
    if (editId) return edErr(`«${dup[1].name}» уже есть в категории ${catNames(dup[1])}`);
    closeSheet();
    return addExisting(dup);
  }
  if (!editId && Object.keys(cats).length && !Object.keys(editCats).length) return edErr('Выбери категорию');
  const id = editId || newId();
  const base = editId ? {} : { [`products/${id}/active`]: editActivate, [`products/${id}/checked`]: false };
  write({
    ...base,
    [`products/${id}/name`]: name,
    [`products/${id}/note`]: $('edNote').value.trim(),
    [`products/${id}/icon`]: editIcon && editIcon !== prodIcon({ name }) ? editIcon : null,
    [`products/${id}/cats`]: Object.keys(editCats).length ? editCats : null,
  });
  closeSheet();
};
$('edHide').onclick = () => { const u = {}; archiveUpd(u, editId); write(u); closeSheet(); };
$('edDelete').onclick = () => {
  if (confirm('Удалить «' + prods[editId].name + '» насовсем?')) write({ [`products/${editId}`]: null });
  closeSheet();
};

// ---------- «Отложено» и корзина ----------
for (const [name, title] of [['later', 'Отложено'], ['cart', 'В корзине']]) $(name + 'Toggle').onclick = () => {
  const ul = $(name + 'List');
  ul.hidden = !ul.hidden;
  $(name + 'Toggle').firstChild.textContent = `${ul.hidden ? '▸' : '▾'} ${title} (`;
};
$('cartClear').onclick = () => {
  const upd = {};
  for (const [id, p] of Object.entries(prods)) if (inCart(p)) archiveUpd(upd, id);
  write(upd);
};

// ---------- Категории (в настройках) ----------
function renderCats() {
  const ul = $('catList');
  ul.innerHTML = '';
  const list = sortedCats();
  list.forEach(([cid, c], i) => {
    const st = catStyle(c, i);
    const li = document.createElement('li');
    li.style.setProperty('--c', st.color);
    li.innerHTML = `<input type="color" class="ccol" title="Цвет"><button class="pico cprev" title="Выбрать иконку"></button><input class="cname"><button class="up">↑</button><button class="down">↓</button><button class="del">✕</button>`;
    const col = li.querySelector('.ccol'), inp = li.querySelector('.cname');
    col.value = st.color;
    li.querySelector('.cprev').innerHTML = iconHtml(st.icon);
    inp.value = c.name;
    col.onchange = () => write({ [`categories/${cid}/color`]: col.value });
    li.querySelector('.cprev').onclick = () => pickIcon(c.icon || null, v => write({ [`categories/${cid}/icon`]: v }));
    inp.onchange = () => inp.value.trim() && write({ [`categories/${cid}/name`]: inp.value.trim() });
    const swap = j => {
      if (j < 0 || j >= list.length) return;
      const upd = {};
      const ids = list.map(x => x[0]);
      [ids[i], ids[j]] = [ids[j], ids[i]];
      ids.forEach((id, k) => upd[`categories/${id}/order`] = k + 1);
      write(upd);
    };
    li.querySelector('.up').onclick = () => swap(i - 1);
    li.querySelector('.down').onclick = () => swap(i + 1);
    li.querySelector('.del').onclick = () => {
      if (!confirm('Удалить категорию «' + c.name + '»? Продукты останутся.')) return;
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

// ---------- Выбор иконки ----------
let pickCb = null;
function pickIcon(current, cb) {
  pickCb = cb;
  const grid = $('pkGrid');
  grid.innerHTML = '';
  for (const [title, ids] of ICON_GROUPS) {
    const h = document.createElement('h4');
    h.textContent = title;
    const box = document.createElement('div');
    box.className = 'pk-icons';
    for (const id of ids) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pk' + (id === current ? ' on' : '');
      b.innerHTML = iconHtml(id);
      b.dataset.id = id;
      b.onclick = () => done(id);
      box.append(b);
    }
    grid.append(h, box);
  }
  $('picker').hidden = false;
  $('picker').querySelector('.sheet-body').scrollTop = 0;
}
function done(v) { $('picker').hidden = true; pickCb && pickCb(v); pickCb = null; }
$('pkAuto').onclick = () => done(null);
$('pkEmoji').onclick = () => { const v = prompt('Вставь свой эмодзи:'); if (v && v.trim()) done(v.trim()); };
$('pkClose').onclick = () => { $('picker').hidden = true; pickCb = null; };
$('picker').onclick = e => { if (e.target.id === 'picker') $('pkClose').click(); };

// Листы занимают только видимую часть экрана, чтобы клавиатура не закрывала кнопки
const vv = window.visualViewport;
function fitSheets() {
  document.documentElement.style.setProperty('--vt', vv.offsetTop + 'px');
  document.documentElement.style.setProperty('--vh', vv.height + 'px');
}
if (vv) { vv.addEventListener('resize', fitSheets); vv.addEventListener('scroll', fitSheets); fitSheets(); }

// ---------- Вкладки ----------
addEventListener('scroll', () => document.body.classList.toggle('scrolled', scrollY > 8), { passive: true });
const TITLES = { tabList: 'Список покупок', tabProducts: 'Продукты', tabSettings: 'Настройки' };
function show(tab) {
  for (const t of Object.keys(TITLES)) $(t).hidden = t !== tab;
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('title').textContent = TITLES[tab];
  if (tab === 'tabProducts') renderProducts();
  if (tab === 'tabSettings') renderCats();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => show(b.dataset.tab));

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
if (!db) show('tabSettings');

// ---------- Голосовой ввод ----------
let rec = null, chunks = [], tick = null, results = [];
const vShow = part => ['vRec', 'vWait', 'vRes'].forEach(x => $(x).hidden = x !== part);
const vErr = msg => { $('vErr').hidden = !msg; $('vErr').textContent = msg || ''; };
function vClose() {
  aborter?.abort();
  if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); }
  rec?.stream.getTracks().forEach(t => t.stop());
  clearInterval(tick);
  $('voice').hidden = true;
}
$('micBtn').onclick = async () => {
  if (!db) return;
  if (!settings.geminiKey) { alert('Сначала добавь ключ Gemini в настройках ⚙'); return show('tabSettings'); }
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
$('vCancel').onclick = $('vClose').onclick = $('vWaitCancel').onclick = vClose;

let aborter = null;
async function parseAudio(blob) {
  const t0 = Date.now();
  tick = setInterval(() => $('vWaitSec').textContent = Math.floor((Date.now() - t0) / 1000) + ' с', 500);
  aborter = new AbortController();
  try {
    if (!blob.size) throw new Error('запись пустая — микрофон ничего не записал.');
    const b64 = await new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(r.result.split(',')[1]);
      r.onerror = fail;
      r.readAsDataURL(blob);
    });
    const mime = (blob.type || 'audio/webm').split(';')[0];
    results = await askGemini([{ inline_data: { mime_type: mime, data: b64 } }], aborter.signal);
    if ($('voice').hidden) return;
    showResults();
  } catch (e) {
    if ($('voice').hidden) return;  // пользователь нажал «Отмена»
    vShow('vRes'); $('vList').innerHTML = ''; vErr('Не получилось: ' + e.message);
  } finally { clearInterval(tick); }
}

// Быстрая модель первой; если она перегружена/недоступна/зависла — следующая.
const MODELS = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
const MODEL_TIMEOUT = 45000;

async function askGemini(parts, signal) {
  const catNames = sortedCats().map(([, c]) => c.name);
  const known = Object.values(prods).map(p => p.name);
  const prompt = `Это голосовая запись: человек перечисляет, что купить в магазине (русский, возможны польские названия и марки).
Верни список товаров. Для каждого:
- name: короткое название товара в именительном падеже, с большой буквы. Если товар уже есть в каталоге — используй ТОЧНО название из каталога.
- note: уточнение (количество, объём, марка, «только …») — несколько слов, как сказано, без пояснений; иначе пустая строка.
- categories: подходящие категории ТОЛЬКО из списка категорий (минимум одна, можно несколько).
Не добавляй ничего, чего не было сказано. Если человек передумал («нет, не надо молока») — не включай.
Категории: ${JSON.stringify(catNames)}
Каталог: ${JSON.stringify(known)}`;
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }, ...parts] }],
    generationConfig: {
      maxOutputTokens: 4096,  // модель иногда зацикливается — не ждём бесконечно
      thinkingConfig: { thinkingLevel: 'low' },  // без этого «думает» минутами
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: { name: { type: 'STRING' }, note: { type: 'STRING' }, categories: { type: 'ARRAY', items: { type: 'STRING' } } },
          required: ['name', 'categories'],
        },
      },
    },
  });
  let lastErr;
  for (const model of MODELS) {
    if (signal.aborted) break;
    const timer = AbortSignal.timeout(MODEL_TIMEOUT);
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.geminiKey },
        body,
        signal: AbortSignal.any([signal, timer]),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        const text = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('');
        try { return JSON.parse(text); } catch { lastErr = new Error('Gemini вернул непонятный ответ.'); continue; }
      }
      const msg = j.error?.message || 'HTTP ' + r.status;
      if (r.status === 400 || r.status === 403) throw new Error(/key/i.test(msg) ? 'ключ Gemini не подходит — проверь его в настройках.' : msg);
      lastErr = new Error(r.status === 429 ? 'исчерпан бесплатный лимит Gemini, попробуй позже.'
        : r.status === 503 ? 'Gemini сейчас перегружен, попробуй через минуту.' : msg);
    } catch (e) {
      if (signal.aborted) throw e;
      if (timer.aborted) { lastErr = new Error('Gemini не ответил вовремя, попробуй ещё раз.'); continue; }
      if (e instanceof TypeError) { lastErr = new Error('нет связи с Gemini (проверь интернет).'); continue; }
      throw e;
    }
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
  const upd = {}, made = {};
  for (const it of results) {
    if (!it.on || !it.name?.trim()) continue;
    const found = findByName(it.name);
    const id = found ? found[0] : made[norm(it.name)] ??= newId();
    upd[`products/${id}/active`] = true;
    upd[`products/${id}/checked`] = false;
    upd[`products/${id}/later`] = null;
    upd[`products/${id}/note`] = (it.note || '').trim();
    if (!found) {
      upd[`products/${id}/name`] = it.name.trim();
      const c = {};
      (it.categories || []).forEach(n => { const cid = catByName[norm(n)]; if (cid) c[cid] = true; });
      if (!Object.keys(c).length && catByName['другое']) c[catByName['другое']] = true;
      if (Object.keys(c).length) upd[`products/${id}/cats`] = c;
    }
  }
  write(upd);
  vClose();
};

render();
if ('serviceWorker' in navigator && !emu) navigator.serviceWorker.register('sw.js');
