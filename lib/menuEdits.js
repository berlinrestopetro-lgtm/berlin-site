// Правки меню из кабинета владельца. Хранятся отдельно от data/menu.json (он в GitHub),
// поэтому обновление сайта (berlin-update) их не затирает.
// data/menu-edits.json:
//   items:   { id: { name, desc, w, cat, photo, pork, hidden, badge, price } } — правки блюд из menu.json
//   added:   [ { id, cat, name, desc, w, photo, pork, hidden, badge, price, iikoLink } ] — блюда, добавленные в кабинете
//   order:   { catId: [id, …] } — порядок блюд в разделе
//   known:   [ iikoId, … ] — позиции iiko, которые владелец уже видел («новые в iiko» — всё, чего здесь нет)
// Фото лежат в data/uploads и отдаются по /uploads/<файл>.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA = path.join(__dirname, '..', 'data');
const BASE = path.join(DATA, 'menu.json');
const FILE = path.join(DATA, 'menu-edits.json');
const UPLOADS = path.join(DATA, 'uploads');

const FIELDS = ['name', 'desc', 'w', 'cat', 'photo', 'pork', 'hidden', 'badge', 'price'];
const BADGES = ['', 'new', 'hit'];

let memo = null; // { mtime, edits }

function load() {
  let st = null;
  try { st = fs.statSync(FILE); } catch { return { items: {}, added: [], order: {}, known: null }; }
  if (memo && memo.mtime === st.mtimeMs) return memo.edits;
  const e = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const edits = { items: e.items || {}, added: e.added || [], order: e.order || {}, known: Array.isArray(e.known) ? e.known : null };
  memo = { mtime: st.mtimeMs, edits };
  return edits;
}

function save(edits) {
  const tmp = FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(edits, null, 1));
  fs.renameSync(tmp, FILE);
  memo = null;
}

function base() { return JSON.parse(fs.readFileSync(BASE, 'utf8')); }

// Полное меню с правками. Скрытые блюда остаются (с hidden: true) — их убирает сервер для гостей.
// matchName — исходное название из menu.json: по нему ищется цена в iiko, даже если название на сайте поменяли.
function merged() {
  const b = base(), e = load();
  const items = b.items.map(it => ({ ...it, matchName: it.name, ...(e.items[it.id] || {}), base: true, edited: !!e.items[it.id] }));
  for (const a of e.added) items.push({ desc: '', w: '', photo: '', pork: false, pl: '', ...a, base: false });
  const pos = new Map();
  for (const [cat, ids] of Object.entries(e.order)) ids.forEach((id, i) => pos.set(cat + '|' + id, i));
  const idx = new Map(items.map((it, i) => [it.id, i]));
  const key = it => { const p = pos.get(it.cat + '|' + it.id); return p == null ? 1e6 + idx.get(it.id) : p; };
  items.sort((a, b2) => key(a) - key(b2));
  return { cats: b.cats, items };
}

const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function clean(input, cats) {
  const out = {};
  if ('name' in input) { out.name = str(input.name, 120); if (!out.name) return { error: 'name' }; }
  if ('desc' in input) out.desc = str(input.desc, 400);
  if ('w' in input) out.w = str(input.w, 40);
  if ('cat' in input) { if (!cats.some(c => c.id === input.cat)) return { error: 'cat' }; out.cat = input.cat; }
  if ('photo' in input) { const p = String(input.photo || ''); if (p && !/^\/uploads\/[a-f0-9]{24}\.(jpg|png|webp)$/.test(p) && !/^[a-zA-Z0-9]+$/.test(p)) return { error: 'photo' }; out.photo = p; }
  if ('pork' in input) out.pork = !!input.pork;
  if ('hidden' in input) out.hidden = !!input.hidden;
  if ('badge' in input) { if (!BADGES.includes(input.badge || '')) return { error: 'badge' }; out.badge = input.badge || ''; }
  if ('price' in input) { const n = Math.round(+input.price); if (!(n >= 0 && n < 1e7)) return { error: 'price' }; out.price = n; }
  return { value: out };
}

function placeInOrder(e, id, oldCat, newCat) {
  if (oldCat && oldCat !== newCat && e.order[oldCat]) e.order[oldCat] = e.order[oldCat].filter(x => x !== id);
}

// Изменить блюдо (из menu.json или добавленное).
function update(id, input) {
  const b = base(), e = load();
  const c = clean(input, b.cats);
  if (c.error) return { ok: false, error: c.error };
  const added = e.added.find(a => a.id === id);
  if (added) {
    placeInOrder(e, id, added.cat, c.value.cat || added.cat);
    Object.assign(added, c.value);
  } else {
    const orig = b.items.find(i => i.id === id);
    if (!orig) return { ok: false, error: 'not_found' };
    const cur = e.items[id] || {};
    placeInOrder(e, id, cur.cat || orig.cat, c.value.cat || cur.cat || orig.cat);
    const next = { ...cur, ...c.value };
    for (const k of Object.keys(next)) if (k in orig ? next[k] === orig[k] : (next[k] === '' || next[k] === false)) delete next[k];
    if (Object.keys(next).length) e.items[id] = next; else delete e.items[id];
  }
  save(e);
  return { ok: true };
}

// Вернуть блюдо из menu.json к исходному виду.
function reset(id) {
  const e = load();
  if (!e.items[id]) return { ok: true };
  delete e.items[id];
  save(e);
  return { ok: true };
}

function add(input) {
  const b = base(), e = load();
  const c = clean({ desc: '', w: '', photo: '', pork: false, hidden: false, badge: '', price: 0, ...input }, b.cats);
  if (c.error) return { ok: false, error: c.error };
  if (!c.value.name || !c.value.cat) return { ok: false, error: !c.value.name ? 'name' : 'cat' };
  const item = { id: 'u' + crypto.randomBytes(5).toString('hex'), ...c.value };
  if (input.iikoId) {
    item.iikoLink = str(input.iikoId, 80);
    if (e.known && !e.known.includes(item.iikoLink)) e.known.push(item.iikoLink);
  }
  e.added.push(item);
  save(e);
  return { ok: true, id: item.id };
}

function remove(id) {
  const e = load();
  const i = e.added.findIndex(a => a.id === id);
  if (i < 0) return { ok: false, error: 'not_found' }; // блюда из menu.json не удаляются, только скрываются
  const [it] = e.added.splice(i, 1);
  if (e.order[it.cat]) e.order[it.cat] = e.order[it.cat].filter(x => x !== id);
  save(e);
  return { ok: true };
}

function setOrder(cat, ids) {
  const m = merged();
  if (!m.cats.some(c => c.id === cat)) return { ok: false, error: 'cat' };
  const inCat = new Set(m.items.filter(i => i.cat === cat).map(i => i.id));
  const list = (Array.isArray(ids) ? ids : []).filter(id => inCat.has(id));
  const e = load();
  e.order[cat] = [...new Set(list)];
  save(e);
  return { ok: true };
}

// Позиции iiko, отмеченные как просмотренные. При первом открытии кабинета все текущие позиции
// считаются известными — дальше в «Новое в iiko» попадает только то, что появится в iiko потом.
function known() { return load().known; }
function setKnown(ids) { const e = load(); e.known = [...new Set(ids.map(String))]; save(e); }
function markKnown(ids) { const e = load(); e.known = [...new Set([...(e.known || []), ...ids.map(String)])]; save(e); return { ok: true }; }
function unmarkKnown(id) { const e = load(); e.known = (e.known || []).filter(x => x !== String(id)); save(e); return { ok: true }; }

// Фото: data:image/...;base64 → data/uploads/<случайное имя>
function savePhoto(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { ok: false, error: 'format' };
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) return { ok: false, error: 'size' };
  const sig = buf.subarray(0, 12);
  const isJpg = sig[0] === 0xff && sig[1] === 0xd8 && sig[2] === 0xff;
  const isPng = sig.toString('hex', 0, 8) === '89504e470d0a1a0a';
  const isWebp = sig.toString('ascii', 0, 4) === 'RIFF' && sig.toString('ascii', 8, 12) === 'WEBP';
  const ext = isJpg ? 'jpg' : isPng ? 'png' : isWebp ? 'webp' : null;
  if (!ext) return { ok: false, error: 'format' };
  fs.mkdirSync(UPLOADS, { recursive: true });
  const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  return { ok: true, url: '/uploads/' + name };
}

module.exports = { merged, update, reset, add, remove, setOrder, known, setKnown, markKnown, unmarkKnown, savePhoto, UPLOADS, FIELDS };
