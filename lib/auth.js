// Вход в журнал броней: один пароль (ADMIN_PASSWORD) и подписанная cookie на 30 дней.
const crypto = require('node:crypto');

const COOKIE = 'berlin_admin';
const DAYS = 30;
const secret = () => process.env.ADMIN_SECRET || process.env.ADMIN_PASSWORD || '';
// В подпись входит пароль: после смены пароля старые входы перестают действовать.
const sign = v => crypto.createHmac('sha256', secret()).update(v + '|' + (process.env.ADMIN_PASSWORD || '')).digest('base64url');

function checkPassword(p) {
  const want = process.env.ADMIN_PASSWORD || '';
  if (want.length < 6) return false; // пароль не задан — вход закрыт
  const a = crypto.createHash('sha256').update(String(p || '')).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

function makeCookie(secure) {
  const exp = Date.now() + DAYS * 864e5;
  const v = `${exp}.${sign(String(exp))}`;
  return `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
}

function clearCookie(secure) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

function isAuthed(req) {
  if (!secret() || !(process.env.ADMIN_PASSWORD || '').length) return false;
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || +exp < Date.now()) return false;
  const good = sign(exp);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}

module.exports = { checkPassword, makeCookie, clearCookie, isAuthed };
