// Sends a message to the restaurant's Telegram chat through a bot.
// TELEGRAM_BOT_TOKEN — from @BotFather; TELEGRAM_CHAT_ID — chat or group where admins get bookings.
async function notify(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) {
    console.log('[telegram] not configured, message:\n' + text);
    return { sent: false };
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error('telegram: ' + (data.description || res.status));
  return { sent: true };
}

module.exports = { notify };
