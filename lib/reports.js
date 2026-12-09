// Кабинет владельца: сводка из OLAP-отчётов iiko за период + сравнение с прошлым периодом той же длины.
// Все запросы идут в одной сессии iiko (одно место в лицензии), результат кэшируется на 10 минут.
const s = require('./iikoServer');
const bookings = require('./bookings');

const CACHE_MIN = +process.env.REPORTS_CACHE_MINUTES || 10;
const cache = new Map();
const REV = 'DishDiscountSumInt', CHECKS = 'UniqOrderId.OrdersCount', GUESTS = 'GuestNum';
const NOT_DELETED = {
  OrderDeleted: { filterType: 'IncludeValues', values: ['NOT_DELETED'] },
  DeletedWithWriteoff: { filterType: 'IncludeValues', values: ['NOT_DELETED'] },
};

const iso = d => d.toISOString().slice(0, 10);
const addDays = (isoDate, n) => { const d = new Date(isoDate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const num = v => (typeof v === 'number' ? v : +v || 0);
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);

async function run(key, opts, state) {
  // Фильтр удалённых заказов: если сервер его не принимает — один раз запоминаем и работаем без него
  if (state.filters !== false) {
    try { return await s.olap(key, { ...opts, extraFilters: NOT_DELETED }); }
    catch (e) { if (/400|filter/i.test(e.message)) state.filters = false; else throw e; }
  }
  return s.olap(key, opts);
}

const totals = rows => {
  const t = rows.reduce((a, r) => ({ rev: a.rev + num(r[REV]), checks: a.checks + num(r[CHECKS]), guests: a.guests + num(r[GUESTS]) }), { rev: 0, checks: 0, guests: 0 });
  t.avgCheck = t.checks ? Math.round(t.rev / t.checks) : 0;
  t.perGuest = t.guests ? Math.round(t.rev / t.guests) : 0;
  return t;
};

async function build(from, to) {
  const len = Math.max(1, daysBetween(from, to));
  const prevFrom = addDays(from, -len), prevTo = from;
  const state = {};
  const agg = [REV, CHECKS, GUESTS];
  const out = await s.withSession(async key => {
    const q = (rows, aggregates = agg, f = from, t = to) => run(key, { rows, aggregates, from: f, to: t }, state).then(r => r.data || []);
    const byDay = await q(['OpenDate.Typed']);
    const prevByDay = await q(['OpenDate.Typed'], agg, prevFrom, prevTo);
    // Дополнительные разрезы: если какой-то не построился, остальной кабинет всё равно показываем
    const errors = [];
    const opt = (name, ...a) => q(...a).catch(e => { errors.push(name + ': ' + e.message.slice(0, 120)); return []; });
    const byHour = await opt('часы', ['HourOpen']);
    const byWeekday = await opt('дни недели', ['DayOfWeekOpen']);
    const dishes = await opt('блюда', ['DishName'], [REV, 'DishAmountInt']);
    const orderTypes = await opt('типы заказов', ['OrderType'], [REV, CHECKS]);
    const payTypes = await opt('оплаты', ['PayTypes'], [REV]);
    const waiters = await opt('официанты', ['WaiterName'], [REV, CHECKS, GUESTS]);
    const discounts = await opt('скидки', ['OpenDate.Typed'], ['DiscountSum', 'DishSumInt']);
    return { byDay, prevByDay, byHour, byWeekday, dishes, orderTypes, payTypes, waiters, discounts, errors };
  });

  const t = totals(out.byDay), p = totals(out.prevByDay);
  const dishList = out.dishes.map(r => ({ name: r.DishName || '—', rev: num(r[REV]), qty: num(r.DishAmountInt) })).filter(d => d.qty > 0);
  const disc = out.discounts.reduce((a, r) => ({ DiscountSum: num(a.DiscountSum) + num(r.DiscountSum), DishSumInt: num(a.DishSumInt) + num(r.DishSumInt) }), {});
  const wb = bookings.list(from, addDays(to, -1));
  return {
    period: { from, to: addDays(to, -1), days: len, prevFrom, prevTo: addDays(prevTo, -1) },
    totals: t, prev: p,
    byDay: out.byDay.map(r => ({ date: r['OpenDate.Typed'], rev: num(r[REV]), checks: num(r[CHECKS]), guests: num(r[GUESTS]) })).sort((a, b) => a.date.localeCompare(b.date)),
    byHour: out.byHour.map(r => ({ hour: +r.HourOpen, rev: num(r[REV]), checks: num(r[CHECKS]) })).sort((a, b) => ((a.hour + 18) % 24) - ((b.hour + 18) % 24)),
    byWeekday: out.byWeekday.map(r => ({ day: r.DayOfWeekOpen, rev: num(r[REV]), checks: num(r[CHECKS]) })),
    topDishes: [...dishList].sort((a, b) => b.rev - a.rev).slice(0, 10),
    lowDishes: [...dishList].sort((a, b) => a.qty - b.qty || a.rev - b.rev).slice(0, 10),
    orderTypes: out.orderTypes.map(r => ({ name: r.OrderType || 'Без типа', rev: num(r[REV]), checks: num(r[CHECKS]) })).sort((a, b) => b.rev - a.rev),
    payTypes: out.payTypes.map(r => ({ name: r.PayTypes || '—', rev: num(r[REV]) })).sort((a, b) => b.rev - a.rev),
    waiters: out.waiters.map(r => ({ name: r.WaiterName || '—', rev: num(r[REV]), checks: num(r[CHECKS]), guests: num(r[GUESTS]) })).filter(w => w.rev > 0).sort((a, b) => b.rev - a.rev),
    discounts: { sum: num(disc.DiscountSum), full: num(disc.DishSumInt) },
    bookings: {
      total: wb.filter(b => !['cancelled'].includes(b.status)).length,
      site: wb.filter(b => b.source === 'site' && b.status !== 'cancelled').length,
      came: wb.filter(b => ['came', 'left'].includes(b.status)).length,
      noshow: wb.filter(b => b.status === 'noshow').length,
      cancelled: wb.filter(b => b.status === 'cancelled').length,
      guests: wb.filter(b => ['came', 'left'].includes(b.status)).reduce((a, b) => a + (+b.guests || 0), 0),
    },
    deletedFilter: state.filters !== false,
    errors: out.errors,
    builtAt: new Date().toISOString(),
  };
}

async function summary(from, to, { fresh = false } = {}) {
  const k = from + '|' + to, c = cache.get(k);
  if (!fresh && c && Date.now() - c.at < CACHE_MIN * 60000) return c.data;
  const data = await build(from, to);
  cache.set(k, { at: Date.now(), data });
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  return data;
}

module.exports = { summary, addDays };
