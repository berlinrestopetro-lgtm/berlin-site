// Проверка, можно ли отправлять заказы с сайта на стол: node scripts/iiko-tables-check.js
// Только читает данные из iikoCloud: кассовые группы, их связь с iiko, залы и столы, типы заказов. Ничего не создаёт.
require('../lib/env').loadEnv();
const iiko = require('../lib/iiko');

const ok = (b, t) => console.log((b ? '✓ ' : '✗ ') + t);
const tryCall = async (path, body) => {
  try { return await iiko.call(path, body); }
  catch (e) { return { __error: e.message.slice(0, 300) }; }
};

(async () => {
  const orgId = await iiko.organizationId();
  console.log('Организация:', orgId);

  const tg = await tryCall('/api/1/terminal_groups', { organizationIds: [orgId], includeDisabled: false });
  if (tg.__error) { ok(false, 'Кассовые группы: ' + tg.__error); process.exit(1); }
  const groups = (tg.terminalGroups || []).flatMap(g => g.items || []);
  ok(groups.length > 0, `Кассовые группы: ${groups.map(g => `${g.name} (${g.id})`).join('; ') || 'нет'}`);
  if (!groups.length) { console.log('  Без кассовой группы заказы с сайта отправить некуда — вопрос к дилеру iiko'); process.exit(1); }
  const ids = groups.map(g => g.id);

  const alive = await tryCall('/api/1/terminal_groups/is_alive', { organizationIds: [orgId], terminalGroupIds: ids });
  if (alive.__error) ok(false, 'Связь с кассой: ' + alive.__error);
  else for (const a of alive.isAliveStatus || []) ok(a.isAlive, `Касса ${groups.find(g => g.id === a.terminalGroupId)?.name || a.terminalGroupId}: ${a.isAlive ? 'на связи' : 'НЕ на связи (касса выключена или iikoTransport не запущен)'}`);

  const sec = await tryCall('/api/1/reserve/available_restaurant_sections', { terminalGroupIds: ids, returnSchema: false });
  if (sec.__error) ok(false, 'Залы и столы: ' + sec.__error);
  else {
    const sections = sec.restaurantSections || [];
    ok(sections.length > 0, `Залы: ${sections.length}`);
    for (const s of sections) {
      const tables = (s.tables || []).filter(t => !t.isDeleted).sort((a, b) => a.number - b.number);
      console.log(`  «${s.name}»: столов ${tables.length} — ${tables.map(t => t.number + (t.name && t.name !== String(t.number) ? ` (${t.name})` : '')).join(', ')}`);
    }
  }

  const ot = await tryCall('/api/1/deliveries/order_types', { organizationIds: [orgId] });
  if (ot.__error) ok(false, 'Типы заказов: ' + ot.__error);
  else {
    const types = (ot.orderTypes || []).flatMap(g => g.items || []).filter(t => !t.isDeleted);
    console.log('Типы заказов:', types.map(t => `${t.name} [${t.orderServiceType}]`).join('; ') || 'нет');
    ok(types.some(t => t.orderServiceType === 'Common'), 'Есть тип заказа для зала (Common)');
  }
  console.log('\nЕсли все пункты с ✓ — iiko готов принимать заказы с сайта на стол. Номера столов выше должны совпадать со столами в зале.');
})().catch(e => { console.log('✗', e.message); process.exit(1); });
