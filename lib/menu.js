// Menu for the site.
// data/menu.json is the presentation source: categories, descriptions, photos, "pork" marks.
// When IIKO_API_LOGIN is set, prices and the stop list come from iiko, matched by dish name.
// If iiko is unreachable, the site keeps working on the last good menu (or on menu.json).
const fs = require('node:fs');
const path = require('node:path');
const iiko = require('./iiko');

const LOCAL = path.join(__dirname, '..', 'data', 'menu.json');
const TTL = (+process.env.MENU_CACHE_MINUTES || 10) * 60 * 1000;

let cache = null; // { menu, at, source }

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'.,()\-–—]/g, ' ').replace(/\s+/g, ' ').trim();

function localMenu() {
  return JSON.parse(fs.readFileSync(LOCAL, 'utf8'));
}

// Сопоставление блюд сайта с iiko.
// 1) ручная таблица data/iiko-map.json: { "Название на сайте": "Название или id в iiko" } ("" — не брать из iiko)
// 2) точное совпадение названия; 3) все слова названия сайта есть в названии iiko.
// Позиции iiko с ценой 0 (полуфабрикаты, посуда) не используются.
// Варианты для летней веранды, Wolt, обедов, персонала и акций не используются — у них другие цены.
// Бар (несколько объёмов и цен в одной строке) — только через ручную таблицу, иначе цена из menu.json.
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
    const name = typeof item === 'string' ? item : item.name;
    const manual = map[name];
    if (manual === '' || manual === null) return null; // "" — не брать из iiko, оставить цену из menu.json
    if (manual) return byId.get(manual) || byAnyName.get(norm(manual)) || null;
    if (item && bar.has(item.cat)) return null;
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

async function fromIiko() {
  const base = localMenu();
  const orgId = await iiko.organizationId();
  const [prod, stopped] = await Promise.all([iiko.products(orgId), iiko.stopList(orgId).catch(() => new Set())]);
  if (!prod.list.length) throw new Error(`iiko: 0 позиций (${prod.via})`);
  const find = matcher(prod.list, base.cats);
  let matched = 0;
  const items = [];
  for (const it of base.items) {
    const p = find(it);
    if (!p) { items.push({ ...it, iiko: false }); continue; }
    matched++;
    items.push({ ...it, iikoId: p.id, iikoName: p.name, price: p.price, pl: it.pl ? '' : it.pl, stop: stopped.has(p.id), iiko: true });
  }
  return { menu: { cats: base.cats, items }, info: { orgId, via: prod.via, products: prod.list.length, matched, local: base.items.length, stopped: stopped.size } };
}

async function getMenu() {
  if (cache && Date.now() - cache.at < TTL) return cache;
  if (!process.env.IIKO_API_LOGIN) {
    cache = { menu: localMenu(), at: Date.now(), source: 'local' };
    return cache;
  }
  try {
    const { menu, info } = await fromIiko();
    cache = { menu, at: Date.now(), source: 'iiko', info };
  } catch (e) {
    console.error('[menu] iiko failed, using fallback:', e.message);
    cache = { menu: cache ? cache.menu : localMenu(), at: Date.now() - TTL + 60 * 1000, source: 'fallback', error: e.message };
  }
  return cache;
}

module.exports = { getMenu, norm, matcher, words };
