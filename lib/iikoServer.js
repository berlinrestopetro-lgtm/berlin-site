// Отчёты с сервера iiko (iikoServer / RMS API) для кабинета владельца.
// Адрес: IIKO_SERVER_URL (https://berlin.iiko.it), сотрудник только с правами на отчёты:
// IIKO_SERVER_LOGIN и IIKO_SERVER_PASS_SHA1 (SHA-1 пароля — сам пароль на сервере не хранится).
// Каждое подключение занимает место в лицензии iiko, поэтому после запроса сразу выходим (logout).
const BASE = () => (process.env.IIKO_SERVER_URL || 'https://berlin.iiko.it').replace(/\/+$/, '') + '/resto/api';

async function req(path, { method = 'GET', body, key } = {}) {
  const url = new URL(BASE() + path);
  if (key) url.searchParams.set('key', key);
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`iikoServer ${path} ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

async function login() {
  const l = process.env.IIKO_SERVER_LOGIN, p = process.env.IIKO_SERVER_PASS_SHA1;
  if (!l || !p) throw new Error('IIKO_SERVER_LOGIN / IIKO_SERVER_PASS_SHA1 не заданы');
  const url = `/auth?login=${encodeURIComponent(l)}&pass=${encodeURIComponent(p)}`;
  return (await req(url)).trim();
}

async function logout(key) {
  try { await req('/logout', { key }); } catch { /* сессия всё равно истечёт */ }
}

// Выполнить fn(key) с одной сессией и обязательно выйти
async function withSession(fn) {
  const key = await login();
  try { return await fn(key); } finally { await logout(key); }
}

const columns = (key, reportType = 'SALES') => req(`/v2/reports/olap/columns?reportType=${reportType}`, { key }).then(JSON.parse);

// OLAP-отчёт по продажам. from/to — 'YYYY-MM-DD', to не включается.
function olap(key, { rows = [], aggregates = [], from, to, reportType = 'SALES', extraFilters = {} }) {
  const body = {
    reportType,
    buildSummary: 'false',
    groupByRowFields: rows,
    groupByColFields: [],
    aggregateFields: aggregates,
    filters: {
      'OpenDate.Typed': { filterType: 'DateRange', periodType: 'CUSTOM', from: from + 'T00:00:00.000', to: to + 'T00:00:00.000', includeLow: true, includeHigh: false },
      ...extraFilters,
    },
  };
  return req('/v2/reports/olap', { method: 'POST', body, key }).then(JSON.parse);
}

module.exports = { withSession, columns, olap, login, logout };
