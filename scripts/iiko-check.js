// Диагностика подключения к iiko: node scripts/iiko-check.js
// Печатает организации, внешние меню, число позиций и совпадений с меню сайта. Ключи не печатает.
require('../lib/env').loadEnv();
const iiko = require('../lib/iiko');
const { norm } = require('../lib/menu');
const local = require('../data/menu.json');
const shape = (o, d = 0) => {
  if (Array.isArray(o)) return o.length ? [shape(o[0], d + 1), `…${o.length}`] : [];
  if (o && typeof o === 'object') { if (d > 3) return '{…}'; const r = {}; for (const k of Object.keys(o).slice(0, 25)) r[k] = shape(o[k], d + 1); return r; }
  return typeof o;
};
(async () => {
  const orgs = await iiko.call('/api/1/organizations', { organizationIds: null, returnAdditionalInfo: false, includeDisabled: false });
  console.log('Организации:', (orgs.organizations || []).map(o => `${o.name} (${o.id})`).join('; '));
  const orgId = await iiko.organizationId();
  let menus = [];
  try { menus = await iiko.externalMenus(orgId); console.log('Внешние меню:', menus.length ? menus.map(m => `${m.name} (id ${m.id})`).join('; ') : 'нет'); }
  catch (e) { console.log('Внешние меню: ошибка', e.message); }
  if (menus.length) {
    const d = await iiko.call('/api/menu/v3/by_id', { externalMenuId: String(menus[0].id), organizationId: orgId, organizationIds: [orgId] });
    console.log('Структура ответа v3:', JSON.stringify(shape(d)).slice(0, 1500));
  }
  const p = await iiko.products(orgId);
  if (p.firstPageKeys) console.log('Поля ответа v2:', p.firstPageKeys.join(', '), '| страниц:', p.pages);
  console.log('Источник:', p.via, '| позиций:', p.list.length, '| с ценой:', p.list.filter(x => x.price != null).length);
  console.log('Примеры:', p.list.slice(0, 5).map(x => `${x.name} — ${x.price}`).join('; '));
  const names = new Set(p.list.map(x => norm(x.name)));
  const miss = local.items.filter(i => !names.has(norm(i.name)));
  console.log(`Совпало с меню сайта: ${local.items.length - miss.length} из ${local.items.length}`);
  if (miss.length) console.log('Нет в iiko (первые 15):', miss.slice(0, 15).map(i => i.name).join('; '));
  try { const s = await iiko.stopList(orgId); console.log('Стоп-лист: позиций', s.size); } catch (e) { console.log('Стоп-лист: ошибка', e.message); }
})().catch(e => { console.error('ОШИБКА:', e.message); process.exit(1); });
