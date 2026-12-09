// Проверка подключения к Sagi: node scripts/sagi-check.js [телефон гостя]
// Токен и коды не печатаются. Телефон гостя в выводе частично скрыт.
require('../lib/env').loadEnv();
const fs = require('node:fs');
const path = require('node:path');
const sagi = require('../lib/sagi');

const mask = p => String(p || '').replace(/^(\+7\d{3})\d{4}(\d{3})$/, '$1••••$2');
const keys = o => (o && typeof o === 'object' ? Object.keys(Array.isArray(o) ? (o[0] || {}) : o).join(', ') : typeof o);

(async () => {
  if (!sagi.configured()) { console.log('✗ В .env нет SAGI_LOGIN / SAGI_PASSWORD. Запустите berlin-sagi'); process.exit(1); }
  console.log('Адрес:', process.env.SAGI_URL || 'https://test.sagibonus.com (тест)');
  try { fs.unlinkSync(path.join(__dirname, '..', 'data', 'sagi-token.json')); } catch { /* нет — и хорошо */ }
  let s;
  try { s = await sagi.login(); }
  catch (e) { console.log('✗ Вход не удался:', e.message); process.exit(1); }
  console.log('✓ Вход выполнен. Роль:', s.role || '—', '· токен до', s.expire || '—');
  console.log('  Филиалы:', s.branches.join(', ') || '—', '→ используем', s.branch_id || '—');
  console.log('  group_id:', s.group_id || '✗ не найден');
  if (!s.branch_id) { console.log('✗ У логина нет филиалов — нужен логин администратора заведения'); process.exit(1); }

  const phone = sagi.normPhone(process.argv[2] || '');
  if (!phone) { console.log('\nЧтобы проверить гостя: berlin-sagi-check +77XXXXXXXXX'); return; }
  console.log('\nГость', mask(phone));
  let u;
  try { u = await sagi.findClient(phone); }
  catch (e) { console.log('✗ Поиск:', e.message); process.exit(1); }
  if (!u) { console.log('— не найден в Sagi (не зарегистрирован)'); return; }
  console.log('✓ Найден:', [u.first_name, u.last_name].filter(Boolean).join(' ') || '(без имени)', '· уровень:', u.gradation_status || '—',
    '· код для списания:', u.send_code_for_use_cashback ? 'нужен' : 'не нужен');
  const info = await sagi.guestInfo(u.id);
  console.log('  Баланс:', info.balance, '· кешбек %:', info.cashback, '· сумма покупок:', info.spend);
  console.log('  Штампы:', info.award ? `${info.award.have}/${info.award.need} «${info.award.title}»` : 'программа не активна');
  console.log('  История:', info.history ? info.history.length + ' операций' : 'недоступна');
  if (info.history?.[0]) console.log('  Последняя:', JSON.stringify(info.history[0]));
  // Поля ответа истории — чтобы подстроить разбор, если формат другой
  const g = s.group_id;
  if (g) {
    try { const raw = await sagi.api(`/api/v1/branches/group/${g}/customers/${u.id}/transactions`); console.log('  Поля истории:', keys(Array.isArray(raw) ? raw : Object.values(raw || {}).find(Array.isArray) || raw)); }
    catch (e) { console.log('  История:', e.message); }
  }
  if (info.errors.length) console.log('  Ошибки:', info.errors.join(' | '));
})();
