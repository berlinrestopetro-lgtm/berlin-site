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

function priceOf(p) {
  const sp = (p.sizePrices || []).find(s => s.price && s.price.isIncludedInMenu !== false) || (p.sizePrices || [])[0];
  return sp && sp.price ? sp.price.currentPrice : null;
}

async function fromIiko() {
  const base = localMenu();
  const orgId = await iiko.organizationId();
  const [nom, stopped] = await Promise.all([iiko.nomenclature(orgId), iiko.stopList(orgId).catch(() => new Set())]);
  const products = (nom.products || []).filter(p => !p.isDeleted && (p.type === 'Dish' || p.type === 'Goods'));
  const byName = new Map();
  for (const p of products) {
    const k = norm(p.name);
    if (!byName.has(k)) byName.set(k, p);
  }
  let matched = 0;
  const items = [];
  for (const it of base.items) {
    const p = byName.get(norm(it.name));
    if (!p) { items.push({ ...it, iiko: false }); continue; }
    matched++;
    const price = priceOf(p);
    items.push({
      ...it,
      iikoId: p.id,
      price: price != null ? price : it.price,
      pl: price != null && it.pl ? '' : it.pl,
      stop: stopped.has(p.id),
      iiko: true,
    });
  }
  return { menu: { cats: base.cats, items }, info: { orgId, products: products.length, matched, local: base.items.length } };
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

module.exports = { getMenu, norm };
