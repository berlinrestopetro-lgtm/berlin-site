// Menu for the site.
// data/menu.json + правки из кабинета (lib/menuEdits.js): разделы, описания, фото, «свинина».
// When IIKO_API_LOGIN is set, prices and the stop list come from iiko, matched by dish name.
// If iiko is unreachable, the site keeps working on the last good menu (or on menu.json).
const fs = require('node:fs');
const path = require('node:path');
const iiko = require('./iiko');
const edits = require('./menuEdits');

const TTL = (+process.env.MENU_CACHE_MINUTES || 10) * 60 * 1000;

let cache = null; // { at, source, data: { orgId, via, products, stopped } }

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'.,()\-–—]/g, ' ').replace(/\s+/g, ' ').trim();


// Сопоставление блюд сайта с iiko.
// 1) ручная таблица data/iiko-map.json: { "Название на сайте": "Название или id в iiko" } ("" — не брать из iiko)
// 2) точное совпадение названия; 3) все слова названия сайта есть в названии iiko.
// Позиции iiko с ценой 0 (полуфабрикаты, посуда) не используются.
// Варианты для летней веранды, Wolt, обедов, персонала и акций не используются — у них другие цены.
// Бар (несколько объёмов и цен в одной строке) и обеды — только через ручную таблицу, иначе цена из menu.json.
const VARIANT = /(летник|вольт|обед|персонал|акция|коктейльный|^л\s)/i;
const STOP_WORDS = new Set(['с', 'и', 'в', 'на', 'по', 'из', 'для']);
const words = s => norm(s).split(' ').filter(w => w && !STOP_WORDS.has(w));

function loadMap() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'iiko-map.json'), 'utf8')); } catch { return {}; }
}

function matcher(list, cats = []) {
  const bar = new Set(cats.filter(c => c.g === 'b').map(c => c.id));
  const all = list.filter(p => p.price != null && p.price > 0);
  const priced = all.filter(p => !VARIANT.test(norm(p.name)));
  const byName = new Map(), byId = new Map();
  const byAnyName = new Map();
  for (const p of all) { const k = norm(p.name); if (!byAnyName.has(k)) byAnyName.set(k, p); byId.set(p.id, p); }
  for (const p of priced) { const k = norm(p.name); if (!byName.has(k)) byName.set(k, p); }
  const map = loadMap();
  return item => {
    if (item && typeof item === 'object' && item.iikoLink) return byId.get(item.iikoLink) || null; // добавлено в кабинете из iiko
    const name = typeof item === 'string' ? item : (item.matchName || item.name);
    const manual = map[name];
    if (manual === '' || manual === null) return null; // "" — не брать из iiko, оставить цену из menu.json
    if (manual) return byId.get(manual) || byAnyName.get(norm(manual)) || null;
    if (item && bar.has(item.cat)) return null;
    if (item && item.cat === 'lunch') return null; // обеды: цены дневного меню из menu.json (в iiko у блюд обеда отдельные позиции)
    const exact = byName.get(norm(name));
    if (exact) return exact;
    const w = words(name);
    if (!w.length) return null;
    const cands = priced.filter(p => { const pw = new Set(words(p.name)); return w.every(x => pw.has(x)); });
    if (!cands.length) return null;
    cands.sort((a, b) => words(a.name).length - words(b.name).length);
    return cands[0];
  };
}

// Данные iiko (позиции и стоп-лист) кэшируются на MENU_CACHE_MINUTES; правки из кабинета
// накладываются при каждом запросе, поэтому изменения видны на сайте сразу.
async function loadIiko() {
  const orgId = await iiko.organizationId();
  const [prod, stopped] = await Promise.all([iiko.products(orgId), iiko.stopList(orgId).catch(() => new Set())]);
  if (!prod.list.length) throw new Error(`iiko: 0 позиций (${prod.via})`);
  return { orgId, via: prod.via, products: prod.list, stopped };
}

function priced(menu, d) {
  const find = matcher(d.products, menu.cats);
  let matched = 0;
  const used = new Set();
  const items = menu.items.map(it => {
    const p = find(it);
    if (!p) return { ...it, iiko: false };
    matched++; used.add(p.id);
    return { ...it, iikoId: p.id, iikoName: p.name, price: p.price, pl: it.pl ? '' : it.pl, stop: d.stopped.has(p.id), iiko: true };
  });
  return { menu: { cats: menu.cats, items }, used, info: { orgId: d.orgId, via: d.via, products: d.products.length, matched, local: menu.items.length, stopped: d.stopped.size } };
}

async function iikoData() {
  if (cache && Date.now() - cache.at < TTL) return cache;
  if (!process.env.IIKO_API_LOGIN) { cache = { at: Date.now(), source: 'local', data: null }; return cache; }
  try {
    cache = { at: Date.now(), source: 'iiko', data: await loadIiko() };
  } catch (e) {
    console.error('[menu] iiko failed, using fallback:', e.message);
    cache = { at: Date.now() - TTL + 60 * 1000, source: 'fallback', data: cache ? cache.data : null, error: e.message };
  }
  return cache;
}

// Меню со всеми блюдами (включая скрытые) — для кабинета.
async function getFullMenu() {
  const c = await iikoData();
  const m = edits.merged();
  if (!c.data) return { menu: m, at: c.at, source: c.source, error: c.error, used: new Set(), products: [] };
  const r = priced(m, c.data);
  return { menu: r.menu, at: c.at, source: c.source, info: r.info, error: c.error, used: r.used, products: c.data.products };
}

const PUBLIC_FIELDS = ['id', 'cat', 'name', 'desc', 'price', 'w', 'photo', 'pork', 'pl', 'stop', 'badge'];

// Меню для гостей: без скрытых блюд и служебных полей.
async function getMenu() {
  const f = await getFullMenu();
  const items = f.menu.items.filter(i => !i.hidden).map(i => { const o = {}; for (const k of PUBLIC_FIELDS) if (i[k] !== undefined) o[k] = i[k]; return o; });
  return { menu: { cats: f.menu.cats, items }, at: f.at, source: f.source, info: f.info, error: f.error };
}

function refresh() { if (cache) cache.at = 0; }

module.exports = { getMenu, getFullMenu, refresh, norm, matcher, words, VARIANT };
