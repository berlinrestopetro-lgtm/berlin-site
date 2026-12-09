// Berlin restaurant site — stage 1 server. No dependencies, Node 20+.
// Run: node server.js   (settings in .env, see .env.example)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
require('./lib/env').loadEnv();
const { getMenu } = require('./lib/menu');
const bookings = require('./lib/bookings');
const auth = require('./lib/auth');

const PORT = +process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.ttf': 'font/ttf', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(data);
}

// Simple per-IP limits: bookings 5 per 10 minutes, admin logins 10 per 15 minutes.
const hits = new Map();
function limited(ip, key = 'b', max = 5, windowMs = 10 * 60 * 1000) {
  const now = Date.now(), k = key + ip;
  const list = (hits.get(k) || []).filter(t => now - t < windowMs);
  list.push(now);
  hits.set(k, list);
  return list.length > max;
}
const isoDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

function readJson(req, max = 10000) {
  return new Promise((resolve, reject) => {
    let size = 0, chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath) {
  let p = decodeURIComponent(urlPath);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const ext = path.extname(file).toLowerCase();
    const cache = ext === '.html' ? 'no-cache' : 'public, max-age=604800';
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (url.pathname === '/api/menu' && req.method === 'GET') {
      const m = await getMenu();
      return send(res, 200, { source: m.source, updatedAt: new Date(m.at).toISOString(), ...m.menu }, undefined, { 'Cache-Control': 'public, max-age=60' });
    }
    if (url.pathname === '/api/booking' && req.method === 'POST') {
      if (limited(ip)) return send(res, 429, { ok: false, errors: ['rate'] });
      const body = await readJson(req);
      if (body.website) return send(res, 200, { ok: true }); // honeypot field, filled only by bots
      const r = await bookings.create(body, { ip });
      return send(res, r.ok ? 200 : 400, r);
    }
    if (url.pathname === '/api/busy' && req.method === 'GET') {
      const date = url.searchParams.get('date');
      if (!isoDate(date)) return send(res, 400, { ok: false });
      return send(res, 200, { ok: true, date, hours: +process.env.BOOKING_HOURS || 2, busy: bookings.busy(date) }, undefined, { 'Cache-Control': 'no-store' });
    }

    // --- журнал броней (для хостес) ---
    if (url.pathname.startsWith('/api/admin/')) {
      const secure = (req.headers['x-forwarded-proto'] || '') === 'https';
      const noStore = { 'Cache-Control': 'no-store' };
      if (url.pathname === '/api/admin/login' && req.method === 'POST') {
        if (limited(ip, 'l', 10, 15 * 60 * 1000)) return send(res, 429, { ok: false, errors: ['rate'] }, undefined, noStore);
        const body = await readJson(req);
        const user = auth.login(body.login, body.password);
        if (!user) return send(res, 401, { ok: false, errors: ['password'] }, undefined, noStore);
        return send(res, 200, { ok: true, name: user.name }, undefined, { ...noStore, 'Set-Cookie': auth.makeCookie(user, secure) });
      }
      if (url.pathname === '/api/admin/logout' && req.method === 'POST') {
        return send(res, 200, { ok: true }, undefined, { ...noStore, 'Set-Cookie': auth.clearCookie(secure) });
      }
      const user = auth.current(req);
      if (!user) return send(res, 401, { ok: false, errors: ['auth'] }, undefined, noStore);
      if (url.pathname === '/api/admin/me') return send(res, 200, { ok: true, user, hours: +process.env.BOOKING_HOURS || 2 }, undefined, noStore);
      if (url.pathname === '/api/admin/owner' && req.method === 'GET') {
        if (user.role !== 'owner') return send(res, 403, { ok: false, errors: ['owner_only'] }, undefined, noStore);
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!isoDate(from) || !isoDate(to) || to < from) return send(res, 400, { ok: false, errors: ['period'] }, undefined, noStore);
        if (!process.env.IIKO_SERVER_LOGIN) return send(res, 503, { ok: false, errors: ['not_configured'] }, undefined, noStore);
        try {
          const data = await require('./lib/reports').summary(from, require('./lib/reports').addDays(to, 1), { fresh: url.searchParams.get('fresh') === '1' });
          return send(res, 200, { ok: true, ...data }, undefined, noStore);
        } catch (e) {
          console.error('[owner]', e.message);
          return send(res, 502, { ok: false, errors: ['iiko'], detail: /лиценз|license|session/i.test(e.message) ? 'license' : 'iiko' }, undefined, noStore);
        }
      }
      if (url.pathname === '/api/admin/agent') {
        if (user.role !== 'owner') return send(res, 403, { ok: false, errors: ['owner_only'] }, undefined, noStore);
        const agent = require('./lib/agent');
        if (!agent.configured() || !process.env.IIKO_SERVER_LOGIN) return send(res, 503, { ok: false, errors: ['not_configured'] }, undefined, noStore);
        if (req.method === 'GET') return send(res, 200, { ok: true, usage: agent.monthUsage() }, undefined, noStore);
        if (req.method !== 'POST') return send(res, 405, { ok: false }, undefined, noStore);
        if (limited(user.login, 'ai', 30, 60 * 60 * 1000)) return send(res, 429, { ok: false, errors: ['rate'] }, undefined, noStore);
        try {
          const body = await readJson(req, 60000);
          const r = await agent.ask(Array.isArray(body.history) ? body.history : [], user.login);
          return send(res, 200, { ok: true, ...r }, undefined, noStore);
        } catch (e) {
          console.error('[agent]', e.message);
          const detail = e.status === 401 ? 'key' : e.status === 429 ? 'busy' : /credit|billing|balance/i.test(e.message) ? 'balance' : 'error';
          return send(res, 502, { ok: false, errors: ['ai'], detail }, undefined, noStore);
        }
      }
      if (url.pathname === '/api/admin/bookings' && req.method === 'GET') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        return send(res, 200, { ok: true, bookings: bookings.list(isoDate(from) ? from : null, isoDate(to) ? to : null) }, undefined, noStore);
      }
      if (url.pathname === '/api/admin/bookings' && req.method === 'POST') {
        const r = bookings.staffCreate(await readJson(req), user);
        return send(res, r.ok ? 200 : 400, r, undefined, noStore);
      }
      const m = url.pathname.match(/^\/api\/admin\/bookings\/([a-z0-9]+)$/);
      if (m && req.method === 'PATCH') {
        const r = bookings.update(m[1], await readJson(req), user);
        return send(res, r.ok ? 200 : (r.errors[0] === 'not_found' ? 404 : 400), r, undefined, noStore);
      }
      return send(res, 404, { ok: false, error: 'not found' }, undefined, noStore);
    }

    // Личный кабинет гостя (бонусы Sagi)
    if (url.pathname.startsWith('/api/guest/')) {
      const guest = require('./lib/guest'), sagi = require('./lib/sagi');
      const secure = (req.headers['x-forwarded-proto'] || '') === 'https';
      const noStore = { 'Cache-Control': 'no-store' };
      if (!sagi.configured() || !process.env.ADMIN_SECRET || process.env.SAGI_GUEST_LOGIN !== '1') return send(res, 503, { ok: false, error: 'not_configured' }, undefined, noStore);
      try {
        if (url.pathname === '/api/guest/code' && req.method === 'POST') {
          if (limited(ip, 'gc', 5, 15 * 60 * 1000)) return send(res, 429, { ok: false, error: 'rate' }, undefined, noStore);
          const body = await readJson(req, 2000);
          const r = await guest.requestCode(body.phone);
          return send(res, r.ok ? 200 : (r.error === 'not_member' ? 404 : 400), r, undefined, noStore);
        }
        if (url.pathname === '/api/guest/verify' && req.method === 'POST') {
          if (limited(ip, 'gv', 15, 15 * 60 * 1000)) return send(res, 429, { ok: false, error: 'rate' }, undefined, noStore);
          const body = await readJson(req, 2000);
          const r = await guest.verifyCode(body.phone, body.code);
          if (!r.ok) return send(res, 400, r, undefined, noStore);
          return send(res, 200, { ok: true }, undefined, { ...noStore, 'Set-Cookie': guest.makeCookie(r.guest, secure) });
        }
        if (url.pathname === '/api/guest/logout' && req.method === 'POST') {
          return send(res, 200, { ok: true }, undefined, { ...noStore, 'Set-Cookie': guest.clearCookie(secure) });
        }
        if (url.pathname === '/api/guest/me' && req.method === 'GET') {
          const g = guest.current(req);
          if (!g) return send(res, 401, { ok: false, error: 'auth' }, undefined, noStore);
          return send(res, 200, { ok: true, guest: await guest.profile(g, url.searchParams.get('fresh') === '1') }, undefined, noStore);
        }
      } catch (e) {
        console.error('[guest]', e.message);
        return send(res, 502, { ok: false, error: 'sagi' }, undefined, noStore);
      }
      return send(res, 404, { ok: false, error: 'not found' }, undefined, noStore);
    }

    if (url.pathname === '/api/health') {
      const m = await getMenu();
      return send(res, 200, { ok: true, menu: m.source, menuInfo: m.info || null, menuError: m.error || null,
        telegram: !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID), admin: !!process.env.ADMIN_SECRET, sagi: require('./lib/sagi').configured() ? (process.env.SAGI_URL || 'test') : false, staff: require('./lib/users').list().length });
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error('[server]', e);
    return send(res, 500, { ok: false, error: 'server' });
  }
});

server.listen(PORT, HOST, () => console.log(`Berlin site: http://${HOST}:${PORT}`));
