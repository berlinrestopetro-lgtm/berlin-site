// Вход гостя в личный кабинет: телефон → код (Sagi присылает его в WhatsApp гостя и сам проверяет) → cookie на 30 дней.
// SAGI_OTP=cashback — старый способ: SMS-код списания бонусов, сверяем сами.
// Коды хранятся только в памяти в виде хэша, живут 5 минут, 5 попыток ввода. В лог не пишутся.
const crypto = require('node:crypto');
const sagi = require('./sagi');

const COOKIE = 'berlin_guest';
const DAYS = 30;
const CODE_TTL = 5 * 60 * 1000;
const secret = () => 'guest|' + (process.env.ADMIN_SECRET || '');
const hmac = s => crypto.createHmac('sha256', secret()).update(s).digest('base64url');
const pending = new Map(); // phone → {hash, exp, tries, userId, name}

function safeEq(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// Отправить код. Возвращает {ok} или {ok:false, error}
async function requestCode(phoneRaw) {
  const phone = sagi.normPhone(phoneRaw);
  if (!phone) return { ok: false, error: 'bad_phone' };
  const prev = pending.get(phone);
  if (prev && prev.exp - CODE_TTL + 60000 > Date.now()) return { ok: false, error: 'wait' }; // не чаще раза в минуту
  let user;
  try { user = await sagi.findClient(phone); }
  catch (e) { if (e.status === 403 || e.code === 4052) return { ok: false, error: 'blocked' }; throw e; }
  if (!user?.id) return { ok: false, error: 'not_member' };
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
  if (process.env.SAGI_OTP === 'cashback') {
    const code = await sagi.sendCode(user.id);
    pending.set(phone, { hash: hmac(phone + '|' + code), exp: Date.now() + CODE_TTL, tries: 0, userId: String(user.id), name });
  } else {
    await sagi.sendLoginOtp(phone);
    pending.set(phone, { remote: true, exp: Date.now() + CODE_TTL, tries: 0, userId: String(user.id), name });
  }
  return { ok: true, phone };
}

// Проверить код. Возвращает {ok, cookie-данные} или {ok:false, error}
async function verifyCode(phoneRaw, codeRaw) {
  const phone = sagi.normPhone(phoneRaw);
  const p = phone && pending.get(phone);
  if (!p || p.exp < Date.now()) { if (phone) pending.delete(phone); return { ok: false, error: 'expired' }; }
  if (++p.tries > 5) { pending.delete(phone); return { ok: false, error: 'too_many' }; }
  const code = String(codeRaw || '').replace(/\D/g, '');
  if (!/^\d{3,8}$/.test(code)) return { ok: false, error: 'wrong_code', left: 5 - p.tries };
  const good = p.remote ? await sagi.verifyLoginOtp(phone, code) : safeEq(hmac(phone + '|' + code), p.hash);
  if (!good) return { ok: false, error: 'wrong_code', left: 5 - p.tries };
  pending.delete(phone);
  return { ok: true, guest: { phone, userId: p.userId, name: p.name } };
}

function makeCookie(g, secure) {
  const exp = Date.now() + DAYS * 864e5;
  const body = `${g.phone.slice(1)}.${g.userId}.${exp}`;
  return `${COOKIE}=${body}.${hmac(body)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
}
const clearCookie = secure => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

function current(req) {
  if (!process.env.ADMIN_SECRET) return null;
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 4) return null;
  const [ph, userId, exp, sig] = parts;
  if (+exp < Date.now() || !/^\d+$/.test(userId) || !safeEq(sig, hmac(`${ph}.${userId}.${exp}`))) return null;
  return { phone: '+' + ph, userId };
}

// Данные кабинета кэшируются на минуту, чтобы не упираться в лимиты Sagi
const cache = new Map();
async function profile(g, fresh) {
  const c = cache.get(g.userId);
  if (c && !fresh && Date.now() - c.at < 60000) return c.data;
  const [user, info] = await Promise.all([sagi.findClient(g.phone).catch(() => null), sagi.guestInfo(g.userId)]);
  const data = { phone: g.phone, name: user ? [user.first_name, user.last_name].filter(Boolean).join(' ') : '',
    birthday: user?.birthday || '', level: user?.gradation_status || '', ...info };
  delete data.errors;
  if (info.errors.length) console.error('[guest] Sagi:', info.errors.join(' | '));
  cache.set(g.userId, { at: Date.now(), data });
  return data;
}

module.exports = { requestCode, verifyCode, makeCookie, clearCookie, current, profile };
