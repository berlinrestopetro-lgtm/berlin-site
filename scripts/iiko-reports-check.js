// Проверка доступа к отчётам iiko: node scripts/iiko-reports-check.js
// Печатает доступные поля отчёта по продажам и выручку за последние 7 дней. Пароль не печатает.
require('../lib/env').loadEnv();
const s = require('../lib/iikoServer');
const iso = d => d.toISOString().slice(0, 10);
(async () => {
  console.log('Сервер:', process.env.IIKO_SERVER_URL || 'https://berlin.iiko.it', '| логин:', process.env.IIKO_SERVER_LOGIN || '(не задан)');
  await s.withSession(async key => {
    console.log('Вход: OK');
    const cols = await s.columns(key);
    const names = Object.keys(cols);
    console.log('Полей в отчёте по продажам:', names.length);
    const want = /(DishDiscountSum|DishSum|OrdersCount|GuestNum|DishAmount|DishName|OpenDate|HourOpen|DayOfWeek|OrderType|PayTypes|Waiter|Delivery|Store|Department|Discount)/i;
    console.log('Нужные поля:', names.filter(n => want.test(n)).join(', '));
    const to = new Date(), from = new Date(Date.now() - 7 * 864e5);
    const tryAgg = ['DishDiscountSumInt', 'UniqOrderId.OrdersCount', 'GuestNum'].filter(a => names.includes(a));
    if (!tryAgg.length) { console.log('Стандартных полей выручки нет — пришлите этот вывод'); return; }
    const r = await s.olap(key, { rows: ['OpenDate.Typed'], aggregates: tryAgg, from: iso(from), to: iso(to) });
    console.log('Выручка по дням (7 дней):');
    for (const row of r.data || []) console.log(' ', JSON.stringify(row));
  });
  console.log('Выход: OK (место в лицензии освобождено)');
})().catch(e => { console.error('ОШИБКА:', e.message); process.exit(1); });
