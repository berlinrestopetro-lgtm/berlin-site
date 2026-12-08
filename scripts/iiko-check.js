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
  const { matcher, words } = require('../lib/menu');
  const find = matcher(p.list);
  const priced = p.list.filter(x => x.price > 0);
  const miss = [], fuzzy = [];
  for (const i of local.items) {
    const m = find(i.name);
    if (!m) miss.push(i);
    else if (norm(m.name) !== norm(i.name)) fuzzy.push(`${i.name} → ${m.name} (${m.price})`);
  }
  console.log(`Совпало с меню сайта: ${local.items.length - miss.length} из ${local.items.length} (позиций iiko с ценой > 0: ${priced.length})`);
  if (fuzzy.length) console.log(`\nСовпали по словам (проверить): ${fuzzy.length}\n  ` + fuzzy.join('\n  '));
  if (miss.length) {
    console.log(`\nНе найдены в iiko: ${miss.length}`);
    for (const i of miss) {
      const w = words(i.name);
      const best = priced.map(x => { const xw = new Set(words(x.name)); return [w.filter(t => xw.has(t) || [...xw].some(y => y.startsWith(t.slice(0, 5)) && t.length > 4)).length, x]; })
        .filter(r => r[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 2).map(r => r[1].name);
      console.log(`  ${i.name}` + (best.length ? `  ≈ ${best.join(' / ')}` : ''));
    }
  }
  try { const s = await iiko.stopList(orgId); console.log('Стоп-лист: позиций', s.size); } catch (e) { console.log('Стоп-лист: ошибка', e.message); }
})().catch(e => { console.error('ОШИБКА:', e.message); process.exit(1); });
