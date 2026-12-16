import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness, PW } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { RESOURCES } from '../src/schema.ts';
import { ok } from './fixtures.ts';

let h: Harness; let A: Client; let B: Client; let tidB: string; let tidA: string;
before(async () => {
  h = await startHarness(); A = await registerTenant(h, 'Attacker Co', 'a@att.test'); B = await registerTenant(h, 'Victim Co', 'v@vic.test');
  tidA = (await A.get('/api/v1/auth/me')).json.tenant.id; const d = (await B.post('/api/v1/demo/create')).json; tidB = d.tenant_id; await B.post('/api/v1/auth/switch-tenant', { tenant_id: tidB });
});
after(async () => { await h.close(); });

test('SCENARIO 9a: tenant isolation by identifier manipulation across EVERY resource (read, update, delete, list)', async () => {
  let probed = 0; const leaks: string[] = [];
  for (const r of RESOURCES) {
    const row = h.db.get(`SELECT id, version FROM ${r.table} WHERE tenant_id = ? LIMIT 1`, [tidB]); if (!row) continue; probed++;
    const g = await A.get(`/api/v1/${r.name}/${row.id}`); if (g.status === 200) leaks.push(`GET ${r.name}`);
    if (!r.immutable) { const p = await A.patch(`/api/v1/${r.name}/${row.id}`, { version: row.version }); if (p.status === 200) leaks.push(`PATCH ${r.name}`); }
    if (!r.immutable && !r.noDelete) { const x = await A.del(`/api/v1/${r.name}/${row.id}`); if (x.status === 200) leaks.push(`DELETE ${r.name}`); }
    const l = await A.get(`/api/v1/${r.name}?limit=200`); if (l.status === 200 && JSON.stringify(l.json).includes(row.id)) leaks.push(`LIST ${r.name}`);
    const still = h.db.get(`SELECT COUNT(*) n FROM ${r.table} WHERE tenant_id = ? AND id = ?`, [tidB, row.id])!.n; assert.equal(still, 1, `${r.name} row survived`);
  }
  assert.ok(probed >= 40, `probed ${probed} resources`); assert.deepEqual(leaks, []);
});
test('SCENARIO 9b: cross-tenant references and tenant_id spoofing are refused; custom routes also hide foreign ids', async () => {
  const cust = h.db.get('SELECT id FROM customers WHERE tenant_id = ? LIMIT 1', [tidB])!.id; const est = h.db.get('SELECT id FROM estimates WHERE tenant_id = ? LIMIT 1', [tidB])!.id; const contract = h.db.get('SELECT id FROM contracts WHERE tenant_id = ? LIMIT 1', [tidB])!.id; const inv = h.db.get('SELECT id FROM invoices WHERE tenant_id = ? LIMIT 1', [tidB])!.id; const job = h.db.get('SELECT id FROM jobs WHERE tenant_id = ? LIMIT 1', [tidB])!.id;
  assert.notEqual((await A.post('/api/v1/properties', { customer_id: cust, name: 'x', address: 'y' })).status, 201, 'foreign customer ref');
  const spoof = await A.post('/api/v1/customers', { name: 'Spoof', tenant_id: tidB }); assert.ok([201, 422, 403].includes(spoof.status)); assert.equal(h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ? AND name = ?', [tidB, 'Spoof'])!.n, 0);
  for (const [m, p] of [['POST', `/api/v1/estimates/${est}/calculate`], ['GET', `/api/v1/estimates/${est}/explain`], ['GET', `/api/v1/estimates/${est}/versions/1`], ['GET', `/api/v1/estimates/${est}/versions/1/verify`], ['POST', `/api/v1/estimates/${est}/proposals`], ['GET', `/api/v1/contracts/${contract}/profitability`], ['GET', `/api/v1/contracts/${contract}/projection`], ['GET', `/api/v1/customers/${cust}/timeline`], ['GET', `/api/v1/customers/${cust}/value`], ['GET', `/api/v1/invoices/${inv}/balance`], ['POST', `/api/v1/jobs/${job}/start`], ['POST', `/api/v1/jobs/${job}/assign`], ['GET', `/api/v1/jobs/${job}/profitability`], ['POST', `/api/v1/invoices/${inv}/send`], ['POST', `/api/v1/payments`]] as const) { const r = await A.call(m, p, m === 'POST' ? (p.endsWith('payments') ? { invoice_id: inv, amount: 1, method: 'cash' } : { number: 'X', due_date: '2030-01-01', crew_id: 'x', scheduled_start: 'a', scheduled_end: 'b' }) : undefined); assert.ok([403, 404, 422].includes(r.status), `${m} ${p} -> ${r.status}`); assert.ok(![200, 201].includes(r.status), `${m} ${p} must not succeed`); }
  assert.equal((await A.get(`/api/v1/search?q=Harbor`)).json.results.length, 0, 'search is tenant-scoped');
  const exp = (await A.get('/api/v1/admin/export')).buf!.toString(); assert.ok(!exp.includes(tidB) && !exp.includes('Harbor'), 'export has no foreign data');
  assert.equal((await A.post('/api/v1/auth/switch-tenant', { tenant_id: tidB })).status >= 400, true, 'cannot switch into a tenant without membership');
  assert.equal(h.db.get('SELECT COUNT(*) n FROM invoices WHERE tenant_id = ? AND status = ?', [tidB, 'partial'])!.n, 1, 'victim data untouched');
});
test('SCENARIO 9c: injection, XSS payloads, oversize/invalid bodies, protected fields, role restrictions, API-key limits, CSRF', async () => {
  for (const q of ["' OR 1=1 --", "%'; DROP TABLE customers; --", '\\', '%_%']) { const r = await A.get(`/api/v1/customers?q=${encodeURIComponent(q)}`); assert.ok([200, 422].includes(r.status)); assert.ok(!JSON.stringify(r.json).includes('Maple')); }
  assert.equal((await A.get('/api/v1/customers?f_name=x%27%20OR%201=1')).status < 500, true); assert.equal((await A.get('/api/v1/customers?sort=name;drop')).status, 422);
  assert.ok(h.db.get('SELECT COUNT(*) n FROM customers')!.n > 0, 'tables still exist');
  const xss = '<img src=x onerror=alert(1)><script>alert(1)</script>'; const c = await A.post('/api/v1/customers', { name: xss }); assert.equal(c.status, 201); const g = await A.get(`/api/v1/customers/${c.json.data.id}`); assert.equal(g.headers.get('content-type')?.startsWith('application/json'), true); assert.equal(g.headers.get('x-content-type-options'), 'nosniff'); assert.match(g.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  const bigStatus = await fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A.token}` }, body: JSON.stringify({ name: 'x'.repeat(1_200_000) }) }).then((r) => r.status, () => 'connection closed'); assert.ok(bigStatus === 413 || bigStatus === 'connection closed', String(bigStatus)); assert.equal(h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ? AND length(name) > 1000000', [tidA])!.n, 0);
  const raw = (b: string) => fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close', Authorization: `Bearer ${A.token}` }, body: b }).catch(() => fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close', Authorization: `Bearer ${A.token}` }, body: b })); const bad = await raw('{not json'); assert.equal(bad.status, 422);
  assert.equal((await A.post('/api/v1/customers', { name: 123 })).status, 422); assert.equal((await A.post('/api/v1/customers', { name: 'ok', type: 'spaceship' })).status, 422); assert.equal((await A.post('/api/v1/customers', { })).status, 422);
  assert.equal((await A.patch(`/api/v1/estimates/${(await A.get('/api/v1/estimates')).json.data[0]?.id ?? 'x'}`, { status: 'approved', version: 1 })).status >= 400, true);
  // role restriction: a read-only auditor cannot write; a field technician cannot see costs or finance
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const rid = (k: string) => roles.find((r: any) => r.key === k).id;
  const mk = async (email: string, key: string) => { const inv = await A.post('/api/v1/admin/users/invite', { email, name: key, role_id: rid(key) }); assert.equal(inv.status, 201, JSON.stringify(inv.json)); const rs = await new Client(h.base).call('POST', '/api/v1/auth/password/reset', { token: inv.json.dev_reset_token, password: PW }, { noAuth: true }); assert.equal(rs.status, 200); const cl = new Client(h.base); assert.equal((await cl.login(email, PW, { tenant_id: tidA })).status, 200); return cl; };
  const aud = await mk('aud@att.test', 'auditor'); const tech = await mk('tech@att.test', 'field_technician');
  assert.equal((await aud.post('/api/v1/customers', { name: 'nope' })).status, 403); assert.equal((await aud.get('/api/v1/customers')).status, 200); assert.equal((await aud.post('/api/v1/admin/users/invite', { email: 'z@z.test', name: 'z', role_id: rid('owner') })).status, 403);
  assert.equal((await tech.get('/api/v1/invoices')).status, 403); assert.equal((await tech.get('/api/v1/reports/profitability')).status, 403); assert.equal((await tech.get('/api/v1/admin/audit')).status, 403); assert.equal((await tech.get('/api/v1/platform/tenants')).status, 403);
  // privilege escalation: cannot grant a role with more power than your own
  const esc = await aud.patch(`/api/v1/admin/users/${(await A.get('/api/v1/admin/users')).json.data[0].id}`, { role_id: rid('owner') }); assert.ok([403, 404, 405].includes(esc.status));
  // API key never exceeds creator and cannot hit admin routes without scope
  const key = (await ok(A.post('/api/v1/admin/api-keys', { name: 'k', scopes: ['customers:read'] }))); const k = new Client(h.base); k.token = key.key ?? key.api_key ?? key.data?.key; assert.equal((await k.get('/api/v1/customers')).status, 200); assert.equal((await k.post('/api/v1/customers', { name: 'x' })).status, 403); assert.equal((await k.get('/api/v1/admin/users')).status, 403);
  // CSRF: cookie session without the header is refused; with header from a foreign origin refused
  const login = await fetch(h.base + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@att.test', password: PW }) }); const cookie = (login.headers.getSetCookie?.() ?? []).map((x) => x.split(';')[0]).join('; '); assert.ok(cookie.includes('sb_session'));
  assert.match((login.headers.getSetCookie?.() ?? []).join(';'), /HttpOnly/); assert.match((login.headers.getSetCookie?.() ?? []).join(';'), /SameSite=Strict/);
  assert.equal((await fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ name: 'csrf' }) })).status, 403);
  assert.equal((await fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie, 'X-SB-CSRF': '1', Origin: 'https://evil.example' }, body: JSON.stringify({ name: 'csrf' }) })).status, 403);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ? AND name = ?', [tidA, 'csrf'])!.n, 0);
  // unauthenticated
  assert.equal((await new Client(h.base).get('/api/v1/customers')).status, 401); assert.equal((await new Client(h.base).get('/api/v1/admin/export')).status, 401);
  // secrets never in API output
  const me = JSON.stringify((await A.get('/api/v1/auth/me')).json); assert.ok(!/password|hash|secret/i.test(me));
});
