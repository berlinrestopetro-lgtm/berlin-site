// AI-помощник владельца: отвечает на вопросы по продажам iiko и журналу броней.
// Модель Claude (Anthropic API) сама решает, какие отчёты запросить, через инструменты ниже.
// Только чтение: инструменты ничего не меняют ни в iiko, ни в журнале.
// Настройки (.env, вводятся командой berlin-ai): ANTHROPIC_API_KEY, ANTHROPIC_MODEL (по умолчанию claude-sonnet-5-5).
const fs = require('node:fs');
const path = require('node:path');
const iiko = require('./iikoServer');
const bookings = require('./bookings');

const API = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '') + '/v1/messages';
const MODEL = () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const USAGE = path.join(__dirname, '..', 'data', 'agent-usage.jsonl');
const configured = () => !!process.env.ANTHROPIC_API_KEY;
const MAX_STEPS = 10, MAX_ROWS = 300, MAX_DAYS = 400;

const NOT_DELETED = {
  OrderDeleted: { filterType: 'IncludeValues', values: ['NOT_DELETED'] },
  DeletedWithWriteoff: { filterType: 'IncludeValues', values: ['NOT_DELETED'] },
};
const isoOk = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const days = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Asia/Almaty' });

// Список полей OLAP с сервера iiko (кэш на сутки)
let fieldsCache = null;
async function fields() {
  if (fieldsCache && Date.now() - fieldsCache.at < 864e5) return fieldsCache.data;
  const raw = await iiko.withSession(key => iiko.columns(key));
  const data = {};
  for (const [id, f] of Object.entries(raw || {})) data[id] = { name: f.name || id, group: !!f.groupingAllowed, agg: !!f.aggregationAllowed, filter: !!f.filteringAllowed, type: f.type || '' };
  fieldsCache = { at: Date.now(), data };
  return data;
}

const TOOLS = [
  {
    name: 'sales_report',
    description: 'Отчёт о продажах из iiko (OLAP). Группирует продажи по выбранным полям и считает показатели за период. ' +
      'Основные поля группировки: OpenDate.Typed (дата), DayOfWeekOpen (день недели), HourOpen (час открытия чека), DishName (блюдо), ' +
      'WaiterName (официант), OrderType (зал/доставка/самовывоз), PayTypes (способ оплаты). ' +
      'Основные показатели: DishDiscountSumInt (выручка с учётом скидок), DishSumInt (сумма без скидок), DiscountSum (сумма скидок), ' +
      'DishAmountInt (порций продано), UniqOrderId.OrdersCount (число чеков), GuestNum (гостей). ' +
      'Другие поля можно узнать инструментом list_fields. Возвращает до 300 строк, отсортированных по первому показателю по убыванию.',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Первый день периода, YYYY-MM-DD' },
        to: { type: 'string', description: 'Последний день периода включительно, YYYY-MM-DD' },
        group_by: { type: 'array', items: { type: 'string' }, maxItems: 3, description: 'Поля группировки (0–3)' },
        metrics: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6, description: 'Показатели' },
        filters: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } },
          description: 'Необязательно: оставить только эти значения поля, например {"DishName":["Рулька"]} или {"DayOfWeekOpen":["FRIDAY"]} (дни недели: MONDAY…SUNDAY), {"HourOpen":["22","23"]}' },
      },
      required: ['from', 'to', 'metrics'],
    },
  },
  {
    name: 'list_fields',
    description: 'Список доступных полей отчёта о продажах iiko с русскими названиями. Используй, если нужного поля нет в описании sales_report.',
    input_schema: { type: 'object', properties: { search: { type: 'string', description: 'Необязательно: часть названия для поиска' } } },
  },
  {
    name: 'bookings_report',
    description: 'Брони из журнала хостес за период: всего, с сайта, пришли, не пришли, отменены, гостей, и разбивка по дням.',
    input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
  },
];

async function salesReport(inp) {
  const { from, to } = inp;
  if (!isoOk(from) || !isoOk(to) || to < from) return { error: 'Неверный период: нужны даты YYYY-MM-DD, from ≤ to' };
  if (days(from, to) > MAX_DAYS) return { error: `Период не больше ${MAX_DAYS} дней` };
  const f = await fields();
  const rows = (inp.group_by || []).slice(0, 3), aggs = (inp.metrics || []).slice(0, 6);
  const bad = [...rows.filter(r => !f[r]?.group), ...aggs.filter(a => !f[a]?.agg)];
  if (bad.length) return { error: 'Нет таких полей или по ним нельзя группировать/считать: ' + bad.join(', ') + '. Посмотри list_fields.' };
  const extra = {};
  for (const [k, v] of Object.entries(inp.filters || {})) {
    if (!f[k]?.filter) return { error: 'По полю нельзя фильтровать: ' + k };
    extra[k] = { filterType: 'IncludeValues', values: (Array.isArray(v) ? v : [v]).map(String).slice(0, 50) };
  }
  const opts = { rows, aggregates: aggs, from, to: addDays(to, 1) };
  const data = await iiko.withSession(async key => {
    try { return await iiko.olap(key, { ...opts, extraFilters: { ...NOT_DELETED, ...extra } }); }
    catch (e) { if (/400|filter/i.test(e.message)) return iiko.olap(key, { ...opts, extraFilters: extra }); throw e; }
  });
  const list = (data.data || []).sort((a, b) => (+b[aggs[0]] || 0) - (+a[aggs[0]] || 0));
  const round = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]));
  return { period: { from, to }, rows_total: list.length, rows: list.slice(0, MAX_ROWS).map(round), truncated: list.length > MAX_ROWS };
}

async function listFields(inp) {
  const f = await fields(), q = (inp.search || '').toLowerCase();
  const out = Object.entries(f).filter(([id, x]) => (x.group || x.agg) && (!q || id.toLowerCase().includes(q) || x.name.toLowerCase().includes(q)))
    .map(([id, x]) => `${id} — ${x.name} [${[x.group && 'группировка', x.agg && 'показатель', x.filter && 'фильтр'].filter(Boolean).join(', ')}]`);
  return { count: out.length, fields: out.slice(0, 250) };
}

function bookingsReport({ from, to }) {
  if (!isoOk(from) || !isoOk(to) || to < from) return { error: 'Неверный период' };
  const list = bookings.list(from, to);
  const byDay = {};
  for (const b of list) {
    const d = (byDay[b.date] ||= { total: 0, came: 0, noshow: 0, cancelled: 0, guests: 0 });
    d.total++; if (['came', 'left'].includes(b.status)) { d.came++; d.guests += +b.guests || 0; }
    if (b.status === 'noshow') d.noshow++; if (b.status === 'cancelled') d.cancelled++;
  }
  return {
    total: list.length, from_site: list.filter(b => b.source === 'site').length,
    came: list.filter(b => ['came', 'left'].includes(b.status)).length, noshow: list.filter(b => b.status === 'noshow').length,
    cancelled: list.filter(b => b.status === 'cancelled').length, by_day: byDay,
    note: 'Журнал броней ведётся с декабря 2026, раньше брони записывались в тетрадь.',
  };
}

async function runTool(name, input) {
  try {
    if (name === 'sales_report') return await salesReport(input || {});
    if (name === 'list_fields') return await listFields(input || {});
    if (name === 'bookings_report') return bookingsReport(input || {});
    return { error: 'Нет такого инструмента' };
  } catch (e) {
    console.error('[agent] tool', name, e.message);
    return { error: /лиценз|license/i.test(e.message) ? 'iiko: нет свободной лицензии, попробуйте позже' : 'Ошибка запроса к iiko: ' + e.message.slice(0, 200) };
  }
}

function system() {
  const d = today();
  const dow = new Date(d + 'T12:00:00Z').toLocaleDateString('ru-RU', { weekday: 'long', timeZone: 'UTC' });
  return `Ты — аналитик ресторана BERLIN (пивной ресторан, Петропавловск, Казахстан; открыт с 10:00 до 01:00). Отвечаешь владельцу.
Сегодня ${d}, ${dow}. Валюта — тенге (₸).

Как работать:
- Данные бери только из инструментов. Ничего не выдумывай. Если данных не хватает или запрос не удался — так и скажи.
- Сначала подумай, какие отчёты нужны, и запроси их. Для сравнения периодов запроси оба периода.
- Выручка — DishDiscountSumInt (с учётом скидок). Средний чек = выручка / UniqOrderId.OrdersCount. На гостя = выручка / GuestNum.
- Чеки после полуночи относятся к дате открытия чека.
- Себестоимости, склада и закупок у тебя нет — если спрашивают про них, скажи, что этих данных нет.
- «Прошлая неделя» — с понедельника по воскресенье. «Этот месяц» — с 1-го числа по сегодня; сравнивай с тем же числом дней прошлого месяца.

Как отвечать:
- По-русски, коротко и по делу, как опытный управляющий: сначала главный вывод, потом 3–6 пунктов с цифрами.
- Числа с пробелами между тысячами: 1 234 567 ₸. Проценты — с одним знаком после запятой.
- Если есть явный практический вывод (заготовки, смены, меню, акции) — предложи его одной-двумя фразами, но не навязывай.
- Без таблиц и заголовков. Можно **жирный** и списки через «- ».`;
}

function logUsage(user, u) {
  try { fs.appendFileSync(USAGE, JSON.stringify({ at: new Date().toISOString(), user, model: MODEL(), in: u.in, out: u.out, cacheRead: u.cr, cacheWrite: u.cw }) + '\n'); }
  catch { /* не критично */ }
}

async function callClaude(messages) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODEL(), max_tokens: 1500,
      system: [{ type: 'text', text: system(), cache_control: { type: 'ephemeral' } }],
      tools: TOOLS, messages,
    }),
    signal: AbortSignal.timeout(90000),
  });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { j = null; }
  if (!res.ok) {
    const e = new Error(`Anthropic ${res.status}: ${j?.error?.message || text.slice(0, 200)}`);
    e.status = res.status; e.type = j?.error?.type; throw e;
  }
  return j;
}

// history: [{role:'user'|'assistant', text}] — последние реплики чата; возвращает {answer, steps}
async function ask(history, user) {
  const msgs = history.slice(-12).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.text || '').slice(0, 4000) }))
    .filter(m => m.content);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new Error('нет вопроса');
  const usage = { in: 0, out: 0, cr: 0, cw: 0 };
  let steps = 0;
  try {
    for (;;) {
      const r = await callClaude(msgs);
      const u = r.usage || {};
      usage.in += u.input_tokens || 0; usage.out += u.output_tokens || 0;
      usage.cr += u.cache_read_input_tokens || 0; usage.cw += u.cache_creation_input_tokens || 0;
      msgs.push({ role: 'assistant', content: r.content });
      const calls = (r.content || []).filter(c => c.type === 'tool_use');
      if (r.stop_reason !== 'tool_use' || !calls.length) {
        const answer = (r.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
        return { answer: answer || 'Не получилось сформулировать ответ. Попробуйте переформулировать вопрос.', steps };
      }
      if (++steps > MAX_STEPS) {
        return { answer: 'Вопрос оказался слишком сложным: понадобилось слишком много отчётов. Попробуйте разбить его на части или сузить период.', steps };
      }
      const results = [];
      for (const c of calls) {
        const out = await runTool(c.name, c.input);
        results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out).slice(0, 60000), ...(out?.error ? { is_error: true } : {}) });
      }
      msgs.push({ role: 'user', content: results });
    }
  } finally { logUsage(user, usage); }
}

// Расход за текущий месяц в токенах (для подсказки в кабинете)
function monthUsage() {
  const m = new Date().toISOString().slice(0, 7);
  let n = 0, tin = 0, tout = 0;
  try {
    for (const l of fs.readFileSync(USAGE, 'utf8').split('\n')) {
      if (!l.startsWith('{"at":"' + m)) continue;
      const x = JSON.parse(l); n++; tin += (x.in || 0) + (x.cacheRead || 0) + (x.cacheWrite || 0); tout += x.out || 0;
    }
  } catch { /* файла ещё нет */ }
  return { questions: n, inputTokens: tin, outputTokens: tout };
}

module.exports = { configured, ask, monthUsage, TOOLS, runTool, system };
