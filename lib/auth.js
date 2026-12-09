// Вход в журнал броней: логин + пароль сотрудника, подписанная cookie на 30 дней.
// В подпись входит хэш пароля сотрудника: после смены пароля или удаления сотрудника его вход перестаёт действовать.
const crypto = require('node:crypto');
const users = require('./users');

const COOKIE = 'berlin_admin';
const DAYS = 30;
const secret = () => process.env.ADMIN_SECRET || '';
const sign = (login, exp, key) => crypto.createHmac('sha256', secret()).update(`${login}|${exp}|${key}`).digest('base64url');

function login(loginName, password) {
  if (!secret()) return null; // без ADMIN_SECRET вход закрыт
  return users.verify(loginName, password);
}

function makeCookie(user, secure) {
  const exp = Date.now() + DAYS * 864e5;
  const v = `${encodeURIComponent(user.login)}.${exp}.${sign(user.login, exp, user.key)}`;
  return `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
}

function clearCookie(secure) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

// Возвращает {login, name} сотрудника или null
function current(req) {
  if (!secret()) return null;
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [l, exp, sig] = m[1].split('.');
  if (!l || !exp || !sig || +exp < Date.now()) return null;
  const u = users.get(decodeURIComponent(l));
  if (!u) return null;
  const good = sign(u.login, exp, u.key);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  return { login: u.login, name: u.name, role: u.role };
}

module.exports = { login, makeCookie, clearCookie, current };
