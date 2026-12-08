// Minimal iikoCloud API client (iikoTransport public API v1).
// Docs: https://api-ru.iiko.services/docs
const BASE = () => (process.env.IIKO_API_URL || 'https://api-ru.iiko.services').replace(/\/$/, '');

let token = null;
let tokenAt = 0;

async function call(path, body, retry = true) {
  if (!token || Date.now() - tokenAt > 50 * 60 * 1000) await auth();
  const res = await fetch(BASE() + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 && retry) { token = null; return call(path, body, false); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`iiko ${path} ${res.status}: ${data.errorDescription || data.error || ''}`);
  return data;
}

async function auth() {
  const apiLogin = process.env.IIKO_API_LOGIN;
  if (!apiLogin) throw new Error('IIKO_API_LOGIN is not set');
  const res = await fetch(BASE() + '/api/1/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiLogin }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) throw new Error(`iiko auth ${res.status}: ${data.errorDescription || 'no token'}`);
  token = data.token;
  tokenAt = Date.now();
}

async function organizationId() {
  if (process.env.IIKO_ORGANIZATION_ID) return process.env.IIKO_ORGANIZATION_ID;
  const data = await call('/api/1/organizations', { organizationIds: null, returnAdditionalInfo: false, includeDisabled: false });
  const orgs = data.organizations || [];
  if (!orgs.length) throw new Error('iiko: no organizations for this API key');
  const named = orgs.find(o => /berlin/i.test(o.name || ''));
  return (named || orgs[0]).id;
}

async function nomenclature(orgId) {
  return call('/api/1/nomenclature', { organizationId: orgId });
}

// Returns Set of productIds that are out of stock (balance <= 0) on any terminal of the organization.
async function stopList(orgId) {
  const data = await call('/api/1/stop_lists', { organizationIds: [orgId] });
  const out = new Set();
  for (const org of data.terminalGroupStopLists || []) {
    for (const tg of org.items || []) {
      for (const it of tg.items || []) if ((it.balance ?? 0) <= 0) out.add(it.productId);
    }
  }
  return out;
}

module.exports = { organizationId, nomenclature, stopList, call };
