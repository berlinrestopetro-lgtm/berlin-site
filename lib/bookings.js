// Table booking requests: validation, storage (data/bookings.jsonl) and Telegram notice.
const fs = require('node:fs');
const path = require('node:path');
const { notify } = require('./telegram');

const FILE = path.join(__dirname, '..', 'data', 'bookings.jsonl');
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function clean(s, max) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function validate(b) {
  const r = {
    name: clean(b.name, 60),
    phone: clean(b.phone, 30).replace(/[^\d+]/g, ''),
    date: clean(b.date, 10),
    time: clean(b.time, 5),
    guests: Math.round(+b.guests),
    place: clean(b.place, 40),
    comment: clean(b.comment, 300),
    consent: b.consent === true,
  };
  const errors = [];
  if (r.name.length < 2) errors.push('name');
  const digits = r.phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 12) errors.push('phone');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) errors.push('date');
  if (!/^\d{2}:\d{2}$/.test(r.time)) errors.push('time');
  if (!(r.guests >= 1 && r.guests <= 40)) errors.push('guests');
  if (!r.consent) errors.push('consent');
  const day = new Date(r.date + 'T00:00:00');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (isNaN(day) || day < today || day - today > 62 * 864e5) errors.push('date');
  return { booking: r, errors: [...new Set(errors)] };
}

async function create(body, meta) {
  const { booking, errors } = validate(body || {});
  if (errors.length) return { ok: false, errors };
  const rec = { id: Date.now().toString(36), createdAt: new Date().toISOString(), ...booking, ip: meta.ip };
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

module.exports = { create, validate };
