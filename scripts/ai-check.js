// Проверка AI-помощника: node scripts/ai-check.js ["вопрос"]
require('../lib/env').loadEnv();
const agent = require('../lib/agent');
(async () => {
  if (!agent.configured()) { console.log('✗ Нет ANTHROPIC_API_KEY. Запустите berlin-ai'); process.exit(1); }
  if (!process.env.IIKO_SERVER_LOGIN) console.log('! Нет доступа к отчётам iiko (berlin-iiko-reports) — помощник сможет отвечать только по броням');
  const q = process.argv[2] || 'Какая была выручка, сколько чеков и средний чек за вчера? Ответь в 2–3 строки.';
  console.log('Вопрос:', q, '\n…думаю (до минуты)');
  const t = Date.now();
  try {
    const r = await agent.ask([{ role: 'user', text: q }], 'check');
    console.log('\n' + r.answer + `\n\n✓ Работает. Отчётов запрошено: ${r.steps}, время ${Math.round((Date.now() - t) / 1000)} с`);
  } catch (e) { console.log('✗', e.message); process.exit(1); }
})();
