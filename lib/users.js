// Сотрудники журнала броней: data/users.json, у каждого свой логин и пароль.
// Пароли хранятся только в виде хэша (scrypt). Управление — scripts/users.js (на сервере: berlin-user).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = path.join(__dirname, '..', 'data', 'users.json');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}
function save(list) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

const hash = (password, salt) => crypto.scryptSync(String(password), salt, 32).toString('hex');
const normLogin = s => String(s || '').trim().toLowerCase();

function setUser(login, name, password) {
  login = normLogin(login);
  if (!/^[a-z0-9_-]{2,20}$/.test(login)) throw new Error('Логин: 2–20 латинских букв или цифр, без точек и пробелов');
  if (String(password).length < 8) throw new Error('Пароль не короче 8 символов');
  const list = load();
  const salt = crypto.randomBytes(16).toString('hex');
  const rec = { login, name: String(name || login).trim().slice(0, 40), salt, hash: hash(password, salt), updatedAt: new Date().toISOString() };
  const i = list.findIndex(u => u.login === login);
  if (i >= 0) list[i] = { ...list[i], ...rec, name: name ? rec.name : list[i].name }; else list.push({ role: 'staff', ...rec });
  save(list);
  return rec;
}

// Роль: staff — журнал броней; owner — ещё и кабинет владельца (выручка и отчёты)
function setRole(login, role) {
  if (!['staff', 'owner'].includes(role)) throw new Error('Роль: staff или owner');
  const list = load(), u = list.find(x => x.login === normLogin(login));
  if (!u) throw new Error('Нет такого логина');
  u.role = role; save(list); return u;
}

function removeUser(login) {
  const list = load(), n = list.length;
  save(list.filter(u => u.login !== normLogin(login)));
  return list.length !== n;
}

// Проверка входа. Возвращает {login, name, key} или null. key меняется при смене пароля.
function verify(login, password) {
  login = normLogin(login);
  const u = load().find(x => x.login === login);
  if (u) {
    const a = Buffer.from(hash(password, u.salt), 'hex'), b = Buffer.from(u.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? { login: u.login, name: u.name, role: u.role || 'staff', key: u.hash } : null;
  }
  // Общий пароль из .env (ADMIN_PASSWORD) — вход «admin», пока не заведены личные логины
  const shared = process.env.ADMIN_PASSWORD || '';
  if (login === 'admin' && shared.length >= 6) {
    const a = crypto.createHash('sha256').update(String(password || '')).digest();
    const b = crypto.createHash('sha256').update(shared).digest();
    if (crypto.timingSafeEqual(a, b)) return { login: 'admin', name: 'Администратор', role: 'owner', key: crypto.createHash('sha256').update('admin|' + shared).digest('hex') };
  }
  return null;
}

// Данные сотрудника по логину (для проверки cookie)
function get(login) {
  login = normLogin(login);
  const u = load().find(x => x.login === login);
  if (u) return { login: u.login, name: u.name, role: u.role || 'staff', key: u.hash };
  const shared = process.env.ADMIN_PASSWORD || '';
  if (login === 'admin' && shared.length >= 6) return { login: 'admin', name: 'Администратор', role: 'owner', key: crypto.createHash('sha256').update('admin|' + shared).digest('hex') };
  return null;
}

const list = () => load().map(({ login, name, role, updatedAt }) => ({ login, name, role: role || 'staff', updatedAt }));

module.exports = { setUser, setRole, removeUser, verify, get, list };
