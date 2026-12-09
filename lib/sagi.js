// Бонусная программа Sagi (https://docs.sagibonus.com/integration/).
// Настройки в .env (вводятся на сервере командой berlin-sagi, в GitHub не попадают):
//   SAGI_URL       https://test.sagibonus.com (тест) или https://gateway.sagibonus.com (боевой)
//   SAGI_LOGIN     логин бизнес-кабинета Sagi (телефон)
//   SAGI_PASSWORD  пароль бизнес-кабинета
//   SAGI_BRANCH_ID необязательно: ID филиала, если у логина их несколько
// Токен (действует 365 дней) хранится в data/sagi-token.json и обновляется раз в сутки.
const fs = require('node:fs');
const path = require('node:path');

const TOKEN_FILE = path.join(__dirname, '..', 'data', 'sagi-token.json');
const BASE = () => (process.env.SAGI_URL || 'https://test.sagibonus.com').replace(/\/+$/, '');
const configured = () => !!(process.env.SAGI_LOGIN && process.env.SAGI_PASSWORD);

class SagiError extends Error {
  constructor(status, code, message, where) {
    super(`Sagi ${where}: ${status}${code && code !== status ? ' / ' + code : ''} ${message || ''}`.trim());
    this.status = status; this.code = code; this.sagiMessage = message;
  }
}

// ID в Sagi — 64-битные числа, JavaScript их округляет. Читаем такие числа как строки…
const parseBig = text => JSON.parse(text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"'));
// …и отправляем обратно числами.
const stringifyBig = obj => JSON.stringify(obj).replace(/"(branch_id|user_id|group_id)":"(\d+)"/g, '"$1":$2');

let state = null; // {access_token, expire, saved_at, branch_id, group_id, role, login, base}
function loadState() {
  if (state) return state;
  try {
    const s = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
    if (s.login === process.env.SAGI_LOGIN && s.base === BASE()) state = s;
  } catch { /* нет файла — войдём заново */ }
  return state;
}
function saveState(s) {
  state = s;
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE + '.tmp', JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(TOKEN_FILE + '.tmp', TOKEN_FILE);
}

async function raw(p, { method = 'GET', query, body, token } = {}) {
  const url = new URL(BASE() + p);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  for (let attempt = 0; ; attempt++) {
    let res, text;
    try {
      res = await fetch(url, { method, headers, body: body !== undefined ? stringifyBig(body) : undefined, signal: AbortSignal.timeout(15000) });
      text = await res.text();
    } catch (e) {
      if (attempt < 1) { await new Promise(r => setTimeout(r, 800)); continue; }
      throw new SagiError(0, 0, 'нет связи: ' + e.message, p);
    }
    if ((res.status >= 500 || res.status === 429) && attempt < 1) { await new Promise(r => setTimeout(r, 1000)); continue; }
    let json = null;
    try { json = text ? parseBig(text) : null; } catch { /* не JSON */ }
    const code = json && typeof json === 'object' && 'code' in json ? +json.code : res.status;
    if (!res.ok || (code && code >= 300 && code !== 200 && code !== 201)) {
      throw new SagiError(res.status, code, json?.message || text.slice(0, 200), `${method} ${p}`);
    }
    return json && typeof json === 'object' && 'data' in json ? json.data : json;
  }
}

async function login() {
  const d = await raw('/api/v1/auth/business', { method: 'POST', body: { phone: process.env.SAGI_LOGIN, password: process.env.SAGI_PASSWORD } });
  if (!d?.access_token) throw new SagiError(401, 401, 'в ответе нет access_token', 'auth');
  const branches = d.organization?.branches || [];
  const branch_id = process.env.SAGI_BRANCH_ID || (branches[0] != null ? String(branches[0]) : '');
  const s = { access_token: d.access_token, expire: d.expire, saved_at: Date.now(), role: d.organization?.role || '',
    branches: branches.map(String), branch_id, group_id: process.env.SAGI_GROUP_ID || '', login: process.env.SAGI_LOGIN, base: BASE() };
  if (branch_id && !s.group_id) s.group_id = findKey(await raw(`/api/v1/branches/${branch_id}`, { token: s.access_token }), 'group_id') || '';
  saveState(s);
  return s;
}

// Ищет поле по имени в ответе любой вложенности
function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return undefined;
  if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return String(obj[key]);
  for (const v of Object.values(obj)) { const r = findKey(v, key, depth + 1); if (r) return r; }
  return undefined;
}

async function refresh(s) {
  try {
    const d = await raw('/api/v1/auth/refresh_token', { method: 'POST', token: s.access_token });
    const t = d?.access_token || d?.token;
    if (!t) throw new Error('пустой ответ');
    saveState({ ...s, access_token: t, expire: d.expire || s.expire, saved_at: Date.now() });
  } catch { await login(); }
  return state;
}

async function session() {
  if (!configured()) throw new SagiError(503, 503, 'Sagi не настроен (SAGI_LOGIN / SAGI_PASSWORD)', 'config');
  let s = loadState();
  if (!s) return login();
  const expiresSoon = s.expire && Date.parse(s.expire) - Date.now() < 2 * 864e5;
  if (expiresSoon || Date.now() - (s.saved_at || 0) > 864e5) s = await refresh(s);
  return s;
}

// Запрос с токеном: при 401 — обновить токен/войти заново и повторить один раз
async function api(p, opts = {}) {
  let s = await session();
  try { return await raw(p, { ...opts, token: s.access_token }); }
  catch (e) {
    if (e.status !== 401) throw e;
    s = await login();
    return raw(p, { ...opts, token: s.access_token });
  }
}

// +7 777 123 45 67, 87771234567, 7771234567 → +77771234567 (или null)
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '8' || d[0] === '7')) d = d.slice(1);
  if (d.length !== 10 || d[0] !== '7') return null;
  return '+7' + d;
}

async function findClient(phone) {
  const s = await session();
  try { return await api('/api/v1/promoters/find', { query: { phone, branch_id: s.branch_id } }); }
  catch (e) { if (e.status === 404 || e.code === 404 || e.code === 100) return null; throw e; }
}

async function sendCode(userId) {
  const s = await session();
  const code = await api(`/api/v1/customers/${userId}/send-use-cashback-code`, { method: 'POST', body: { branch_id: s.branch_id } });
  const c = code == null ? '' : String(typeof code === 'object' ? (code.code ?? '') : code).replace(/"/g, '').trim();
  // Сам код в лог не пишем — только что пришло вместо него
  if (!/^\d{4,8}$/.test(c)) throw new Error(`Sagi не вернул код подтверждения (ответ: ${code === null ? 'пусто' : typeof code}${typeof code === 'object' && code ? ', поля ' + Object.keys(code).join(',') : ''})`);
  return c;
}

// Код входа в WhatsApp гостя: отправляет и проверяет сам Sagi (методы входа приложения Sagi)
async function sendLoginOtp(phone) {
  await raw('/api/v1/auth/phone/send-otp', { method: 'POST', body: { phone } });
}
// true — код верный. Токен гостя, который возвращает Sagi, не сохраняем
async function verifyLoginOtp(phone, code) {
  try {
    const d = await raw('/api/v1/auth/phone/verify-otp', { method: 'POST', body: { phone, code } });
    return !!(d && (d.access_token || d.user_id));
  } catch (e) {
    if (e.status === 400 || e.status === 401 || e.status === 403 || e.status === 404) return false;
    throw e;
  }
}

const soft = p => p.catch(e => ({ __error: e.message }));
const num = v => (v === undefined || v === null || v === '' || isNaN(+v) ? null : +v);
const ms = v => { const n = num(v); return n ? (n < 1e12 ? n * 1000 : n) : null; };

// История операций: формат ответа заранее неизвестен — ищем массив и берём понятные поля
function normHistory(d) {
  const arr = Array.isArray(d) ? d : (d && typeof d === 'object' ? Object.values(d).find(Array.isArray) : null) || [];
  const list = arr.map(o => ({
    at: ms(o.paid_at || o.created_at || o.updated_at),
    type: String(o.type || ''),
    status: String(o.status || ''),
    amount: num(o.order_total_amount ?? o.amount ?? o.total_amount),
    cashback: num(o.order_cashback_amount ?? o.cashback_amount ?? o.cashback),
    spent: num(o.paid_from_private_balance ?? o.bonus_amount ?? o.paid_from_balance),
  })).filter(o => o.at || o.amount !== null);
  return list;
}
// Визиты — завершённые покупки (без отменённых и возвратов)
const countVisits = list => list.filter(o => !o.status || o.status === 'COMPLETED').length;

// Всё для личного кабинета гостя одним вызовом
async function guestInfo(userId) {
  const s = await session();
  const b = s.branch_id, g = s.group_id;
  const [pb, cb, award, tx] = await Promise.all([
    soft(api(`/api/v1/branches/${b}/customers/${userId}/private-branch`)),
    soft(api(`/api/v1/branches/${b}/cashback`, { query: { user_id: userId } })),
    soft(api(`/api/v1/branches/${b}/customers/${userId}/award`)),
    g ? soft(api(`/api/v1/branches/group/${g}/customers/${userId}/transactions`)) : Promise.resolve({ __error: 'нет group_id' }),
  ]);
  let balance = pb && !pb.__error ? num(pb.balance) : null;
  if (balance === null && g) {
    const r = await soft(api(`/api/v1/branches/${b}/private/balance`, { query: { user_id: userId, group_id: g } }));
    if (!r?.__error) balance = num(r);
  }
  return {
    balance,
    cashback: cb?.__error ? (pb && !pb.__error ? num(pb.cash_back_percent) : null) : num(cb),
    spend: pb && !pb.__error ? num(pb.spend_amount) : null,
    award: award && !award.__error && award.is_active ? { title: award.title || '', need: num(award.stamp_count), have: num(award.received_stamp_count) } : null,
    visits: tx && !tx.__error ? countVisits(normHistory(tx)) : null,
    history: tx && !tx.__error ? normHistory(tx).slice(0, 30) : null,
    // 423 — программа штампов не включена в филиале, это не ошибка
    errors: [pb, cb, award, tx].filter(x => x?.__error && !/ 423/.test(x.__error)).map(x => x.__error),
  };
}

module.exports = { configured, normPhone, findClient, sendCode, sendLoginOtp, verifyLoginOtp, guestInfo, session, login, api, normHistory, SagiError, parseBig, stringifyBig };
