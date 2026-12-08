// Minimal iikoCloud API client.
// Docs: https://api-ru.iiko.services/docs
const BASE = () => (process.env.IIKO_API_URL || 'https://api-ru.iiko.services').replace(/\/$/, '');

let token = null;
let tokenAt = 0;

async function call(path, body, retry = true) {
  if (!token || Date.now() - tokenAt > 50 * 60 * 1000) await auth();
  const res = await fetch(BASE() + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 && retry) { token = null; return call(path, body, false); }
  if ([502, 503, 504].includes(res.status) && retry) { await new Promise(r => setTimeout(r, 3000)); return call(path, body, false); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.errorDescription || data.message || data.error || JSON.stringify(data).slice(0, 400);
    throw new Error(`iiko ${path} ${res.status}: ${detail}`);
  }
  return data;
}

// Токен: новая схема iiko — POST /api/v2/access_token {apiKey, appId, clientSecret}
// (appId и clientSecret — из приложения на портале api.iiko.help). Если их нет — старая схема v1 {apiLogin}.
async function auth() {
  const apiKey = process.env.IIKO_API_LOGIN;
  if (!apiKey) throw new Error('IIKO_API_LOGIN is not set');
  const appId = process.env.IIKO_APP_ID, clientSecret = process.env.IIKO_CLIENT_SECRET;
  const v2 = !!(appId && clientSecret);
  const res = await fetch(BASE() + (v2 ? '/api/v2/access_token' : '/api/1/access_token'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(v2 ? { appId, clientSecret, apiKey } : { apiLogin: apiKey }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) {
    const hint = !v2 && res.status === 403 ? ' (нужны IIKO_APP_ID и IIKO_CLIENT_SECRET с портала api.iiko.help)' : '';
    throw new Error(`iiko auth ${res.status}: ${data.errorDescription || data.message || 'no token'}${hint}`);
  }
  token = data.token;
  tokenAt = Date.now();
}

async function organizationId() {
  if (process.env.IIKO_ORGANIZATION_ID) return process.env.IIKO_ORGANIZATION_ID;
  const data = await call('/api/1/organizations', { organizationIds: null, returnAdditionalInfo: false, includeDisabled: false });
  const orgs = data.organizations || [];
  if (!orgs.length) throw new Error('iiko: no organizations for this API key');
  const named = orgs.find(o => /berlin/i.test(o.name || ''));
  return (named || orgs[0]).id;
}

// --- Меню ---
// /api/1/nomenclature отключён iiko (410). Основной путь — внешнее меню (витрина iikoWeb):
// POST /api/2/menu → externalMenuId, затем POST /api/menu/v3/by_id.
// Запасной путь, если витрины нет — справочник номенклатуры /api/nomenclature/v2/product/list.
// Ответы разбираются «терпеливо»: из любых вложенных объектов собираются позиции с названием и ценой.

const num = v => (typeof v === 'number' && isFinite(v) ? v : null);

function findPrice(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 5) return null;
  for (const k of ['currentPrice', 'price', 'defaultSalePrice']) {
    const v = o[k];
    if (num(v) != null) return v;
    if (v && typeof v === 'object') { const r = findPrice(v, depth + 1); if (r != null) return r; }
  }
  for (const k of ['sizePrices', 'itemSizes', 'prices', 'sizes']) {
    const arr = o[k];
    if (Array.isArray(arr)) for (const x of arr) { const r = findPrice(x, depth + 1); if (r != null) return r; }
  }
  return null;
}

function collectProducts(root) {
  const out = new Map();
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    const id = o.productId || o.itemId || o.id;
    const looksLikeItem = name && id && ('sizePrices' in o || 'itemSizes' in o || 'prices' in o || 'price' in o || 'defaultSalePrice' in o || 'productId' in o || 'sku' in o);
    if (looksLikeItem && !o.isDeleted && o.isHidden !== true) {
      const key = String(id);
      if (!out.has(key)) out.set(key, { id: key, name, price: findPrice(o) });
    }
    for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') walk(o[k], depth + 1);
  };
  walk(root, 0);
  return [...out.values()];
}

async function externalMenus(orgId) {
  const d = await call('/api/2/menu', {});
  return d.externalMenus || [];
}

// Справочник номенклатуры v2: тело без организации (берётся из ключа), limit 1..1000, постраничная выдача.
async function nomenclatureV2() {
  const pages = [];
  let body = { limit: 1000 }, keys = null;
  for (let i = 0; i < 50; i++) {
    const d = await call('/api/nomenclature/v2/product/list', body);
    pages.push(d);
    if (!keys) keys = Object.keys(d);
    const list = Array.isArray(d) ? d : (d.products || d.items || d.data || d.result || []);
    const cur = d.nextCursor || d.cursor || d.next || (d.pagination && (d.pagination.nextCursor || d.pagination.next));
    if (typeof cur === 'string' && cur) { body = { limit: 1000, cursor: cur }; continue; }
    if (Array.isArray(list) && list.length === 1000) { body = { limit: 1000, offset: (i + 1) * 1000 }; continue; }
    break;
  }
  return { pages, keys };
}

async function products(orgId) {
  let menus = [];
  try { menus = await externalMenus(orgId); } catch (e) { menus = []; }
  if (menus.length) {
    const pick = (process.env.IIKO_EXTERNAL_MENU_ID && menus.find(m => String(m.id) === process.env.IIKO_EXTERNAL_MENU_ID))
      || menus.find(m => /сайт|site|berlin/i.test(m.name || '')) || menus[0];
    const d = await call('/api/menu/v3/by_id', { externalMenuId: String(pick.id), organizationId: orgId, organizationIds: [orgId] });
    return { via: `external menu «${pick.name || pick.id}»`, list: collectProducts(d) };
  }
  const d = await nomenclatureV2();
  return { via: 'справочник номенклатуры v2 (витрина в iikoWeb не создана)', list: collectProducts(d.pages), pages: d.pages.length, firstPageKeys: d.keys };
}

// Returns Set of productIds that are out of stock (balance <= 0) on any terminal of the organization.
async function stopList(orgId) {
  const data = await call('/api/1/stop_lists', { organizationIds: [orgId] });
  const out = new Set();
  for (const org of data.terminalGroupStopLists || []) {
    for (const tg of org.items || []) {
      for (const it of tg.items || []) if ((it.balance ?? 0) <= 0) out.add(it.productId);
    }
  }
  return out;
}

module.exports = { organizationId, products, externalMenus, stopList, call, collectProducts };
