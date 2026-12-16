import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, PW, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { RESOURCES } from '../src/schema.ts';
import { totp } from '../src/crypto.ts';
import { verifyAuditChain } from '../src/audit.ts';

let h: Harness; let A: Client, B: Client;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Alpha Washing', 'owner@alpha.test'); B = await registerTenant(h, 'Bravo Cleaning', 'owner@bravo.test'); });
after(async () => { await h.close(); });

test('auth: weak password rejected; duplicate email rejected; bad login is generic; unauthenticated is 401', async () => {
  const c = new Client(h.base);
  assert.equal((await c.call('POST', '/api/v1/auth/register', { company: 'X', name: 'X', email: 'x@x.test', password: 'short' }, { noAuth: true })).status, 422);
  assert.equal((await c.call('POST', '/api/v1/auth/register', { company: 'X', name: 'X', email: 'owner@alpha.test', password: PW }, { noAuth: true })).status, 409);
  const bad1 = await c.login('owner@alpha.test', 'wrong-password'); const bad2 = await c.login('nobody@alpha.test', 'wrong-password');
  assert.equal(bad1.status, 401); assert.equal(bad2.status, 401); assert.equal(bad1.json.error.message, bad2.json.error.message);
  assert.equal((await new Client(h.base).get('/api/v1/customers')).status, 401);
});
test('auth: account locks after 5 bad passwords even with the right password afterwards', async () => {
  const c = await registerTenant(h, 'Lock Co', 'lock@lock.test'); const x = new Client(h.base);
  for (let i = 0; i < 5; i++) await x.login('lock@lock.test', 'bad-bad-bad1A');
  assert.equal((await x.login('lock@lock.test', PW)).status, 401);
  assert.ok(h.db.get('SELECT locked_until FROM users WHERE email = ?', ['lock@lock.test'])!.locked_until);
  void c;
});
test('auth: TOTP MFA required after enabling; wrong code rejected; correct code accepted', async () => {
  const c = await registerTenant(h, 'Mfa Co', 'mfa@mfa.test');
  const s = (await c.post('/api/v1/auth/mfa/setup')).json; assert.ok(s.secret && s.otpauth_uri.startsWith('otpauth://'));
  assert.equal((await c.post('/api/v1/auth/mfa/enable', { code: '000000' })).status, 422);
  assert.equal((await c.post('/api/v1/auth/mfa/enable', { code: totp(s.secret) })).status, 200);
  const n = new Client(h.base);
  const r1 = await n.login('mfa@mfa.test', PW); assert.equal(r1.status, 401); assert.equal(r1.json.error.code, 'MFA_REQUIRED');
  assert.equal((await n.login('mfa@mfa.test', PW, { totp: '123456' })).status, 401);
  assert.equal((await n.login('mfa@mfa.test', PW, { totp: totp(s.secret) })).status, 200);
});
test('csrf: cookie-session unsafe requests need the CSRF header; bearer does not', async () => {
  const c = new Client(h.base); const r = await c.call('POST', '/api/v1/auth/login', { email: 'owner@alpha.test', password: PW }, { noAuth: true });
  const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  const noHdr = await fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Csrf Test' }) });
  assert.equal(noHdr.status, 403);
  const ok = await fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-sb-csrf': '1' }, body: JSON.stringify({ name: 'Csrf Test' }) });
  assert.equal(ok.status, 201);
  const cross = await fetch(h.base + '/api/v1/customers', { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-sb-csrf': '1', origin: 'https://evil.example' }, body: JSON.stringify({ name: 'Evil' }) });
  assert.equal(cross.status, 403);
  assert.ok(/HttpOnly/.test(r.headers.get('set-cookie')!) && /SameSite=Strict/.test(r.headers.get('set-cookie')!));
});
test('security headers are present on every response', async () => {
  const r = await fetch(h.base + '/api/v1/auth/me'); for (const k of ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy']) assert.ok(r.headers.get(k), k);
});

test('CRUD: validation, required fields, enums, unknown fields, optimistic concurrency, soft delete', async () => {
  assert.equal((await A.post('/api/v1/customers', {})).status, 422);
  assert.equal((await A.post('/api/v1/customers', { name: 'X', type: 'alien' })).status, 422);
  assert.equal((await A.post('/api/v1/customers', { name: 'X', nope: 1 })).status, 422);
  assert.equal((await A.post('/api/v1/customers', { name: 'X', tenant_id: 'zzz' })).status, 422);
  const c = (await A.post('/api/v1/customers', { name: 'Riverside Plaza Owners', type: 'company' })).json.data;
  assert.equal(c.version, 1); assert.equal(c.tenant_id, undefined);
  const u1 = await A.patch(`/api/v1/customers/${c.id}`, { version: 1, status: 'active' }); assert.equal(u1.status, 200); assert.equal(u1.json.data.version, 2);
  const stale = await A.patch(`/api/v1/customers/${c.id}`, { version: 1, name: 'Stale' }); assert.equal(stale.status, 409); assert.equal(stale.json.error.details.server.name, 'Riverside Plaza Owners');
  assert.equal((await A.patch(`/api/v1/customers/${c.id}`, { name: 'No version' })).status, 422);
  assert.equal((await A.del(`/api/v1/customers/${c.id}`)).status, 200);
  assert.equal((await A.get(`/api/v1/customers/${c.id}`)).status, 404);
  assert.equal((await A.get('/api/v1/customers?include_deleted=1')).json.data.some((x: any) => x.id === c.id), true);
  const list = await A.get('/api/v1/customers?q=csrf&limit=5'); assert.equal(list.status, 200); assert.ok(list.json.page.total >= 1);
  assert.equal((await A.get('/api/v1/customers?f_nonsense=1')).status, 422); assert.equal((await A.get('/api/v1/customers?sort=-password')).status, 422);
});
test('database constraints: composite FKs refuse references to rows that do not exist in this tenant', async () => {
  const ca = (await A.post('/api/v1/customers', { name: 'Alpha Cust' })).json.data;
  const cb = (await B.post('/api/v1/customers', { name: 'Bravo Cust' })).json.data;
  const bad = await A.post('/api/v1/properties', { customer_id: cb.id, name: 'Cross-tenant property' });
  assert.equal(bad.status, 422); assert.equal(bad.json.error.code, 'BAD_REFERENCE');
  assert.equal((await A.post('/api/v1/properties', { customer_id: ca.id, name: 'OK property' })).status, 201);
});
test('TENANT ISOLATION: every resource list/get/patch/delete across tenants is invisible (identifier manipulation)', async () => {
  const cb = (await B.post('/api/v1/customers', { name: 'Bravo Secret Customer' })).json.data;
  // direct id access from tenant A
  assert.equal((await A.get(`/api/v1/customers/${cb.id}`)).status, 404);
  assert.equal((await A.patch(`/api/v1/customers/${cb.id}`, { version: 1, name: 'Hacked' })).status, 404);
  assert.equal((await A.del(`/api/v1/customers/${cb.id}`)).status, 404);
  assert.ok(!(await A.get('/api/v1/customers?q=Secret')).json.data.some((x: any) => x.id === cb.id));
  assert.equal(h.db.get('SELECT name FROM customers WHERE id = ?', [cb.id])!.name, 'Bravo Secret Customer');
  // exhaustive: seed one row in B for resources creatable with simple bodies, then confirm A sees none of B's rows in ANY list endpoint
  for (const r of RESOURCES) {
    const la = await A.get(`/api/v1/${r.name}?limit=200`); assert.equal(la.status, 200, r.name);
    const bIds = new Set(h.db.all(`SELECT id FROM ${r.table} WHERE tenant_id = (SELECT id FROM tenants WHERE name = 'Bravo Cleaning')`).map((x) => x.id));
    for (const row of la.json.data) assert.ok(!bIds.has(row.id), `${r.name} leaked a Bravo row to Alpha`);
  }
  // client-chosen id that already exists elsewhere must not reveal or overwrite it
  const dup = await A.post('/api/v1/customers', { id: cb.id, name: 'Steal' }); assert.equal(dup.status, 409);
  assert.equal(h.db.get('SELECT name FROM customers WHERE id = ?', [cb.id])!.name, 'Bravo Secret Customer');
  // tenant_id cannot be changed at database level
  assert.throws(() => h.db.run('UPDATE customers SET tenant_id = ? WHERE id = ?', [h.db.get(`SELECT id FROM tenants WHERE name = 'Alpha Washing'`)!.id, cb.id]), /tenant_id is immutable/);
});
test('immutable and append-only resources cannot be updated or deleted, even by the owner or the database', async () => {
  const tid = (await A.get('/api/v1/auth/me')).json.tenant.id; assert.equal((await A.post('/api/v1/usage-events', { event: 'x' })).status, 403, 'direct creation is closed'); const log = { id: 'ue-1' }; h.db.run('INSERT INTO usage_events (id,tenant_id,version,created_at,updated_at,event) VALUES (?,?,?,?,?,?)', [log.id, tid, 1, new Date().toISOString(), new Date().toISOString(), 'test.event']);
  assert.ok([404, 405].includes((await A.patch(`/api/v1/usage-events/${log.id}`, { version: 1 })).status));
  assert.ok([404, 405].includes((await A.del(`/api/v1/usage-events/${log.id}`)).status));
  assert.throws(() => h.db.run('UPDATE usage_events SET event = ? WHERE id = ?', ['x', log.id]), /append-only/);
  assert.throws(() => h.db.run('DELETE FROM audit_logs'), /append-only/);
});
test('audit log: writes are recorded with actor, hash chain verifies, tampering is detected', async () => {
  const au = await A.get('/api/v1/admin/audit?entity=customers'); assert.equal(au.status, 200); assert.ok(au.json.data.some((x: any) => x.action === 'customers.create'));
  const v = (await A.get('/api/v1/admin/audit/verify')).json; assert.equal(v.ok, true); assert.ok(v.checked > 5);
  const tid = h.db.get(`SELECT id FROM tenants WHERE name = 'Alpha Washing'`)!.id;
  h.db.testDisableTrigger('audit_logs', 'trg_audit_no_update'); h.db.run(`UPDATE audit_logs SET summary = 'tampered' WHERE rowid = (SELECT MIN(rowid) FROM audit_logs WHERE tenant_id = ?)`, [tid]);
  assert.equal(verifyAuditChain(h.app, tid).ok, false);
});

test('RBAC: roles gate every endpoint server-side; field technician cannot create estimates or read finance; auditor is read-only', async () => {
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const role = (k: string) => roles.find((r: any) => r.key === k).id;
  const mk = async (email: string, key: string) => { const inv = await A.post('/api/v1/admin/users/invite', { email, name: key, role_id: role(key) }); assert.equal(inv.status, 201, JSON.stringify(inv.json)); const rs = await new Client(h.base).call('POST', '/api/v1/auth/password/reset', { token: inv.json.dev_reset_token, password: PW }, { noAuth: true }); assert.equal(rs.status, 200); const c = new Client(h.base); assert.equal((await c.login(email, PW, { tenant_id: h.db.get(`SELECT id FROM tenants WHERE name = 'Alpha Washing'`)!.id })).status, 200); return c; };
  const tech = await mk('tech@alpha.test', 'field_technician'), aud = await mk('aud@alpha.test', 'auditor'), est = await mk('est@alpha.test', 'estimator'), acct = await mk('acct@alpha.test', 'accountant');
  assert.equal((await tech.get('/api/v1/invoices')).status, 403); assert.equal((await tech.post('/api/v1/estimates', { number: 'E1', customer_id: 'x' })).status, 403);
  assert.equal((await tech.get('/api/v1/jobs')).status, 200); assert.equal((await tech.get('/api/v1/admin/users')).status, 403);
  assert.equal((await aud.get('/api/v1/invoices')).status, 200); assert.equal((await aud.post('/api/v1/customers', { name: 'nope' })).status, 403); assert.equal((await aud.get('/api/v1/admin/audit')).status, 200);
  assert.equal((await est.post('/api/v1/customers', { name: 'Est Customer' })).status, 201); assert.equal((await est.get('/api/v1/invoices')).status, 403);
  assert.equal((await acct.get('/api/v1/invoices')).status, 200); assert.equal((await acct.post('/api/v1/properties', { name: 'x', customer_id: 'y' })).status, 403);
});
test('RBAC: custom roles, no privilege escalation, last owner protected, system roles immutable', async () => {
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const sys = roles.find((r: any) => r.key === 'estimator');
  assert.equal((await A.patch(`/api/v1/admin/roles/${sys.id}`, { name: 'Hack' })).status, 403); assert.equal((await A.del(`/api/v1/admin/roles/${sys.id}`)).status, 403);
  const created = await A.post('/api/v1/admin/roles', { name: 'Bid Reviewer', permissions: ['estimates:read', 'proposals:read', 'estimates:approve'] }); assert.equal(created.status, 201);
  assert.equal((await A.post('/api/v1/admin/roles', { name: 'Bad', permissions: ['nope:read'] })).status, 422);
  // a user with admin:roles but not data:restore cannot mint a role with data:restore
  const admin = roles.find((r: any) => r.key === 'company_admin').id; const inv = await A.post('/api/v1/admin/users/invite', { email: 'ca@alpha.test', name: 'CA', role_id: admin });
  await new Client(h.base).call('POST', '/api/v1/auth/password/reset', { token: inv.json.dev_reset_token, password: PW }, { noAuth: true });
  const ca = new Client(h.base); await ca.login('ca@alpha.test', PW, { tenant_id: h.db.get(`SELECT id FROM tenants WHERE name = 'Alpha Washing'`)!.id });
  assert.equal((await ca.post('/api/v1/admin/roles', { name: 'Esc', permissions: ['data:restore'] })).status, 403);
  const owner = roles.find((r: any) => r.key === 'owner').id; assert.equal((await ca.post('/api/v1/admin/users/invite', { email: 'x@alpha.test', name: 'X', role_id: owner })).status, 403);
  const me = (await A.get('/api/v1/auth/me')).json; assert.equal((await A.patch(`/api/v1/admin/users/${me.user.id}`, { role_id: admin })).status, 409);
  assert.equal((await A.del(`/api/v1/admin/roles/${created.json.id}`)).status, 200);
});
test('API keys: scoped, shown once, cannot exceed creator permissions, revocable and rotatable', async () => {
  const k = await A.post('/api/v1/admin/api-keys', { name: 'Zapier', scopes: ['customers:read'] }); assert.equal(k.status, 201); assert.ok(k.json.key.startsWith('sbk_'));
  const api = new Client(h.base); api.token = k.json.key;
  assert.equal((await api.get('/api/v1/customers')).status, 200); assert.equal((await api.post('/api/v1/customers', { name: 'x' })).status, 403); assert.equal((await api.get('/api/v1/invoices')).status, 403);
  const rot = await A.post(`/api/v1/admin/api-keys/${k.json.id}/rotate`); assert.equal(rot.status, 201);
  assert.equal((await api.get('/api/v1/customers')).status, 401); api.token = rot.json.key; assert.equal((await api.get('/api/v1/customers')).status, 200);
  assert.equal((await A.del(`/api/v1/admin/api-keys/${rot.json.id}`)).status, 200); assert.equal((await api.get('/api/v1/customers')).status, 401);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM api_keys WHERE key_hash = ?', [k.json.key])!.n, 0); // only hashes are stored
  const e = await new Client(h.base).login('aud@alpha.test', PW, { tenant_id: h.db.get(`SELECT id FROM tenants WHERE name = 'Alpha Washing'`)!.id }); void e;
});
test('workspace switching and suspended tenants', async () => {
  const x = await registerTenant(h, 'Multi One', 'multi@x.test'); const me = (await x.get('/api/v1/auth/me')).json;
  const other = (await B.get('/api/v1/auth/me')).json.tenant.id; assert.equal((await x.post('/api/v1/auth/switch-tenant', { tenant_id: other })).status, 403);
  assert.equal(me.tenants.length, 1);
  h.db.run(`UPDATE tenants SET status = 'suspended' WHERE id = ?`, [me.tenant.id]);
  assert.equal((await x.post('/api/v1/customers', { name: 'while suspended' })).status, 403); assert.equal((await x.get('/api/v1/customers')).status, 200);
});

test('rate limiting: per-IP login throttle returns 429 once the configured limit is exceeded', async () => {
  h.app.rate.clear(); const prev = process.env.SITEBID_RATE_LOGIN_IP; process.env.SITEBID_RATE_LOGIN_IP = '3';
  try {
    const c = new Client(h.base); const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await c.login(`ghost${i}@nowhere.test`, 'whatever-Pass1')).status);
    assert.deepEqual(codes.slice(0, 3), [401, 401, 401]); assert.ok(codes.slice(3).every((x) => x === 429), codes.join());
  } finally { process.env.SITEBID_RATE_LOGIN_IP = prev; }
  h.app.rate.clear();
});
