// Captures REAL API responses from a running stack for the frontend page-render smoke test.
// Usage: node scripts/capture-ui-fixtures.mjs [baseUrl]   (default http://localhost:4000)
import { writeFileSync } from 'node:fs';
const BASE = (process.argv[2] ?? 'http://localhost:4000') + '/api/v1';
const login = async (email, password) => (await (await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()).data;
const fixtures = {};
async function grab(token, path, paginated) {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json();
  if (!body.success) throw new Error(`${path}: ${JSON.stringify(body.error)}`);
  fixtures[path.split('?')[0]] = paginated ? { items: body.data, pagination: body.meta.pagination } : body.data;
  return body.data;
}
const user = await login('aarav@finflow.local', 'Demo#Passw0rd');
const admin = await login('admin@finflow.local', 'DevOnly#Admin2026');
const u = user.accessToken, a = admin.accessToken;
for (const p of ['/analytics/dashboard', '/transfers/recipients/recent', '/wallet/summary', '/wallet/balance', '/notifications/unread-count', '/users/profile', '/auth/me']) await grab(u, p);
const sessions = await grab(u, '/auth/sessions');
fixtures['/auth/sessions'] = sessions.map((s) => ({ ...s, ip: '10.0.0.1', userAgent: 'Mozilla/5.0 (fixture)' }));
const txs = await grab(u, '/wallet/transactions?limit=20', true);
for (const p of ['/wallet/ledger', '/notifications', '/transfers']) await grab(u, p, true);
const txId = txs.find((t) => t.type === 'TRANSFER').id;
await grab(u, `/transfers/${txId}`);
for (const p of ['/admin/dashboard', '/admin/analytics?days=30', '/admin/settings/transfer-limits', '/admin/system/health']) await grab(a, p);
const users = await grab(a, '/admin/users', true);
for (const p of ['/admin/wallets', '/admin/transactions', '/admin/ledger', '/admin/suspicious-activity', '/admin/audit-logs', '/admin/outbox']) await grab(a, p, true);
const reports = await grab(a, '/admin/reconciliation', true);
const userId = users.find((x) => x.email === 'aarav@finflow.local').id;
await grab(a, `/admin/users/${userId}`);
await grab(a, `/admin/transactions/${txId}`);
await grab(a, `/admin/reconciliation/reports/${reports[0].id}`);
const ids = { userId, txId, reportId: reports[0].id, user: user.user, admin: admin.user };
writeFileSync(new URL('../frontend/src/test/fixtures/live-api.json', import.meta.url), JSON.stringify({ ids, fixtures }, null, 1));
console.log(`captured ${Object.keys(fixtures).length} endpoints`);
