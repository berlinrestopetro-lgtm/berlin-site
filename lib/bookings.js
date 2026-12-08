// Брони: проверка, хранение (data/bookings.jsonl, одна бронь в строке) и журнал для хостес.
// Брони с сайта приходят со статусом "new"; хостес подтверждает, отмечает приход или отменяет.
const fs = require('node:fs');
const path = require('node:path');
const { notify } = require('./telegram');

const FILE = path.join(__dirname, '..', 'data', 'bookings.jsonl');
const HOURS = +process.env.BOOKING_HOURS || 2; // сколько часов стол считается занятым после времени брони
const STATUSES = ['new', 'confirmed', 'came', 'left', 'cancelled', 'noshow']; // left — гости ушли, стол свободен
const ACTIVE = new Set(['new', 'confirmed', 'came']);
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function clean(s, max) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// --- хранение ---
function loadAll() {
  let text = '';
  try { text = fs.readFileSync(FILE, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const b = JSON.parse(line); if (!b.status) b.status = 'new'; if (!b.source) b.source = 'site'; out.push(b); } catch { /* битая строка — пропускаем */ }
  }
  return out;
}

function saveAll(list) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, list.map(b => JSON.stringify(b)).join('\n') + (list.length ? '\n' : ''));
  fs.renameSync(tmp, FILE);
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const minutes = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

// Занятые столы на дату: [{table, time}] без личных данных — для схемы зала на сайте.
function busy(date) {
  return loadAll()
    .filter(b => b.date === date && b.table && ACTIVE.has(b.status))
    .map(b => ({ table: b.table, time: b.time }));
}

function isBusy(date, time, table, exceptId) {
  if (!table) return false;
  const t = minutes(time);
  return loadAll().some(b => b.id !== exceptId && b.date === date && b.table === table && ACTIVE.has(b.status)
    && Math.abs(minutes(b.time) - t) < HOURS * 60);
}

// --- проверка ---
function validate(b, { staff = false } = {}) {
  const r = {
    name: clean(b.name, 60),
    phone: clean(b.phone, 30).replace(/[^\d+]/g, ''),
    date: clean(b.date, 10),
    time: clean(b.time, 5),
    guests: Math.round(+b.guests),
    table: clean(b.table, 10),
    place: clean(b.place, 40),
    comment: clean(b.comment, 300),
  };
  const errors = [];
  if (r.name.length < 2) errors.push('name');
  const digits = r.phone.replace(/\D/g, '');
  if (staff ? (digits.length && (digits.length < 10 || digits.length > 12)) : (digits.length < 10 || digits.length > 12)) errors.push('phone');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) errors.push('date');
  if (!/^\d{2}:\d{2}$/.test(r.time)) errors.push('time');
  if (!(r.guests >= 1 && r.guests <= 40)) errors.push('guests');
  if (!staff && b.consent !== true) errors.push('consent');
  const day = new Date(r.date + 'T00:00:00');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (isNaN(day) || day < today || day - today > 62 * 864e5) errors.push('date');
  return { booking: r, errors: [...new Set(errors)] };
}

// --- бронь с сайта ---
async function create(body, meta) {
  const { booking, errors } = validate(body || {});
  if (errors.length) return { ok: false, errors };
  const rec = { id: newId(), createdAt: new Date().toISOString(), ...booking, consent: true, source: 'site', status: 'new',
    conflict: isBusy(booking.date, booking.time, booking.table) || undefined, history: [hist(null, 'бронь с сайта')], ip: meta.ip };
  fs.appendFileSync(FILE, JSON.stringify(rec) + '\n');
  const d = new Date(booking.date + 'T00:00:00');
  const dateRu = d.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
  const text = [
    '<b>Новая бронь с сайта</b>',
    `${esc(dateRu)}, ${booking.time} · ${booking.guests} гост.`,
    booking.place ? `Место: ${esc(booking.place)}` : null,
    `Имя: ${esc(booking.name)}`,
    `Телефон: ${esc(booking.phone)}`,
    booking.comment ? `Комментарий: ${esc(booking.comment)}` : null,
    '',
    `WhatsApp: https://wa.me/${booking.phone.replace(/\D/g, '')}`,
  ].filter(x => x !== null).join('\n');
  let notified = false;
  try { notified = (await notify(text)).sent; } catch (e) { console.error('[booking] telegram failed:', e.message); }
  return { ok: true, id: rec.id, notified };
}

// --- журнал хостес ---
function list(from, to) {
  return loadAll()
    .filter(b => (!from || b.date >= from) && (!to || b.date <= to))
    .map(({ ip, ...b }) => b)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

const STATUS_RU = { new: 'вернул(а) в новые', confirmed: 'подтвердил(а)', came: 'отметил(а): пришли', left: 'отметил(а): гости ушли, стол свободен', cancelled: 'отменил(а)', noshow: 'отметил(а): не пришли' };
const FIELD_RU = { name: 'имя', phone: 'телефон', date: 'дату', time: 'время', guests: 'гостей', table: 'стол', comment: 'комментарий' };
const hist = (user, text) => ({ at: new Date().toISOString(), by: user ? user.name : 'Сайт', text });

function staffCreate(body, user) {
  const { booking, errors } = validate(body || {}, { staff: true });
  if (errors.length) return { ok: false, errors };
  if (isBusy(booking.date, booking.time, booking.table)) return { ok: false, errors: ['busy'] };
  const src = ['phone', 'walkin'].includes(body.source) ? body.source : 'phone';
  const rec = { id: newId(), createdAt: new Date().toISOString(), ...booking, source: src, status: 'confirmed',
    createdBy: user ? user.name : undefined, history: [hist(user, src === 'walkin' ? 'посадил(а) без брони' : 'добавил(а) бронь')] };
  fs.appendFileSync(FILE, JSON.stringify(rec) + '\n');
  return { ok: true, booking: rec };
}

function update(id, body, user) {
  const all = loadAll();
  const i = all.findIndex(b => b.id === id);
  if (i < 0) return { ok: false, errors: ['not_found'] };
  const before = all[i];
  const cur = { ...before };
  const notes = [];
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return { ok: false, errors: ['status'] };
    if (body.status !== cur.status) notes.push(STATUS_RU[body.status]);
    cur.status = body.status;
  }
  const edits = ['name', 'phone', 'date', 'time', 'guests', 'table', 'place', 'comment'].filter(k => body[k] !== undefined);
  if (edits.length) {
    const { booking, errors } = validate({ ...cur, ...body }, { staff: true });
    // прошедшую дату при правке не проверяем, если её не меняли
    const errs = errors.filter(e => !(e === 'date' && body.date === undefined));
    if (errs.length) return { ok: false, errors: errs };
    Object.assign(cur, booking);
    const changed = Object.keys(FIELD_RU).filter(k => String(before[k] ?? '') !== String(cur[k] ?? ''));
    if (changed.length) notes.push('изменил(а) ' + changed.map(k => k === 'time' || k === 'table' || k === 'guests' || k === 'date'
      ? `${FIELD_RU[k]} ${before[k] || '—'} → ${cur[k] || '—'}` : FIELD_RU[k]).join(', '));
  }
  if (ACTIVE.has(cur.status) && (edits.length || body.status) && isBusy(cur.date, cur.time, cur.table, cur.id)) return { ok: false, errors: ['busy'] };
  delete cur.conflict;
  cur.updatedAt = new Date().toISOString();
  if (notes.length) cur.history = [...(cur.history || []), hist(user, notes.join('; '))];
  all[i] = cur;
  saveAll(all);
  const { ip, ...pub } = cur;
  return { ok: true, booking: pub };
}

module.exports = { create, validate, busy, list, staffCreate, update, STATUSES };
