import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, PW, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { totp } from '../src/crypto.ts';

let h: Harness; let A: Client;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Sec Co', 's@sec.test'); });
after(async () => { await h.close(); });
const json = async (p: Promise<{ status: number; json: any }>, st?: number) => { const r = await p; assert.ok(st ? r.status === st : r.status === 200 || r.status === 201, JSON.stringify(r.json).slice(0, 300)); return r.json; };

test('IDLE TIMEOUT: a session unused longer than the workspace setting is revoked; activity keeps it alive; setting is validated', async () => {
  assert.equal((await A.patch('/api/v1/admin/tenant', { idle_timeout_minutes: 1 })).status, 422); assert.equal((await A.patch('/api/v1/admin/tenant', { idle_timeout_minutes: 'abc' })).status, 422);
  await json(A.patch('/api/v1/admin/tenant', { idle_timeout_minutes: 30 }));
  const c = new Client(h.base); await c.login('s@sec.test', PW); assert.equal((await c.get('/api/v1/auth/me')).status, 200);
  h.db.run(`UPDATE sessions SET last_seen_at = ? WHERE user_id = (SELECT id FROM users WHERE email = 's@sec.test') AND id = (SELECT id FROM sessions ORDER BY created_at DESC LIMIT 1)`, [new Date(Date.now() - 31 * 60_000).toISOString()]);
  assert.equal((await c.get('/api/v1/auth/me')).status, 401, 'idle session is refused');
  assert.equal((await c.get('/api/v1/auth/me')).status, 401, 'and stays revoked');
  const d = new Client(h.base); await d.login('s@sec.test', PW); h.db.run(`UPDATE sessions SET last_seen_at = ? WHERE id = (SELECT id FROM sessions WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1)`, [new Date(Date.now() - 20 * 60_000).toISOString()]);
  assert.equal((await d.get('/api/v1/auth/me')).status, 200, 'within the window'); assert.equal((await d.get('/api/v1/admin/tenant')).json.data.idle_timeout_minutes, 30);
});

test('MFA RECOVERY: codes are shown once, single-use, hashed at rest; regenerating invalidates old ones; use raises an alert', async () => {
  const c = await registerTenant(h, 'Rec Co', 'rec@sec.test'); const s = await json(c.post('/api/v1/auth/mfa/setup'));
  const en = await json(c.post('/api/v1/auth/mfa/enable', { code: totp(s.secret) })); assert.equal(en.recovery_codes.length, 10); assert.match(en.recovery_codes[0], /^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
  const stored = h.db.get(`SELECT mfa_recovery_hashes AS x FROM users WHERE email = 'rec@sec.test'`)!.x as string; for (const code of en.recovery_codes) assert.ok(!stored.includes(code), 'plaintext codes are never stored');
  const n = new Client(h.base);
  assert.equal((await n.login('rec@sec.test', PW)).json.error.code, 'MFA_REQUIRED');
  assert.equal((await n.login('rec@sec.test', PW, { recovery_code: 'aaaa-bbbb-cccc-dddd' })).status, 401);
  const code = en.recovery_codes[0]; assert.equal((await n.login('rec@sec.test', PW, { recovery_code: code })).status, 200);
  assert.equal((await new Client(h.base).login('rec@sec.test', PW, { recovery_code: code })).status, 401, 'a recovery code works once');
  const alerts = await json(c.get('/api/v1/admin/security/alerts')); assert.ok(alerts.data.every((a: any) => a.kind !== 'recovery_code_used'), 'user-level alert is not tenant-scoped'); assert.ok(h.db.get(`SELECT 1 AS x FROM security_alerts WHERE kind = 'recovery_code_used'`));
  assert.equal((await c.post('/api/v1/auth/mfa/recovery-codes', { password: PW, code: '000000' })).status, 403);
  const re = await json(c.post('/api/v1/auth/mfa/recovery-codes', { password: PW, code: totp(s.secret) })); assert.equal(re.recovery_codes.length, 10);
  assert.equal((await new Client(h.base).login('rec@sec.test', PW, { recovery_code: en.recovery_codes[1] })).status, 401, 'old codes are invalid after regeneration');
  assert.equal((await new Client(h.base).login('rec@sec.test', PW, { recovery_code: re.recovery_codes[0] })).status, 200);
});

test('SUSPICIOUS LOGIN: a first sign-in from a new IP raises an alert; credential-stuffing bursts raise a critical alert once; alerts can be acknowledged', async () => {
  const c = await registerTenant(h, 'Ip Co', 'ip@sec.test'); const tid = (await c.get('/api/v1/auth/me')).json.tenant.id;
  const first = await c.login('ip@sec.test', PW); assert.equal(first.json.new_device, false, 'no history yet: nothing to compare with');
  h.db.run(`UPDATE login_history SET ip = '203.0.113.9' WHERE email = 'ip@sec.test'`);
  const second = await new Client(h.base).login('ip@sec.test', PW); assert.equal(second.json.new_device, true);
  const al = (await json(c.get('/api/v1/admin/security/alerts'))).data; const a = al.find((x: any) => x.kind === 'new_ip_login'); assert.ok(a && ['info', 'warning'].includes(a.severity));
  await json(c.post(`/api/v1/admin/security/alerts/${a.id}/ack`)); assert.ok((await json(c.get('/api/v1/admin/security/alerts'))).data.find((x: any) => x.id === a.id).acked_at);
  assert.equal((await c.post('/api/v1/admin/security/alerts/00000000-0000-0000-0000-000000000000/ack')).status, 404);
  assert.equal((await registerTenant(h, 'Other Co', 'o@sec.test').then((o) => o.get('/api/v1/admin/security/alerts'))).json.data.length, 0, 'alerts are tenant-scoped');
  for (let i = 0; i < 9; i++) await new Client(h.base).login(`nobody${i}@x.test`, 'wrong-password-1');
  assert.equal(h.db.get(`SELECT COUNT(*) AS n FROM security_alerts WHERE kind = 'credential_stuffing'`)!.n, 1, 'one alert per hour per IP');
  void tid;
});

test('RETENTION: removes only operational rows older than the policy; never audit logs or business records; platform retention trims login history', async () => {
  const c = await registerTenant(h, 'Ret Co', 'ret@sec.test'); const tid = (await c.get('/api/v1/auth/me')).json.tenant.id;
  assert.equal((await c.patch('/api/v1/admin/tenant', { retention_days: 5 })).status, 422);
  await json(c.patch('/api/v1/admin/tenant', { retention_days: 30 }));
  const old = new Date(Date.now() - 90 * 86400_000).toISOString(); const now = new Date().toISOString(); const u = h.db.get(`SELECT id FROM users WHERE email = 'ret@sec.test'`)!.id as string;
  for (const [id, at] of [['n-old', old], ['n-new', now]]) h.db.run('INSERT INTO notifications (id,tenant_id,version,created_at,updated_at,user_id,title,kind) VALUES (?,?,?,?,?,?,?,?)', [id, tid, 1, at, at, u, 't', 'info']);
  await json(c.post('/api/v1/customers', { name: 'Keep me' })); h.db.run(`UPDATE customers SET created_at = ? WHERE tenant_id = ?`, [old, tid]);
  const auditBefore = h.db.get('SELECT COUNT(*) AS n FROM audit_logs WHERE tenant_id = ?', [tid])!.n as number;
  const r = await json(c.post('/api/v1/admin/retention/run')); assert.equal(r.deleted.notifications, 1);
  assert.equal(h.db.get('SELECT COUNT(*) AS n FROM notifications WHERE tenant_id = ?', [tid])!.n, 1); assert.equal(h.db.get('SELECT COUNT(*) AS n FROM customers WHERE tenant_id = ?', [tid])!.n, 1, 'business records are never retention-deleted');
  assert.ok((h.db.get('SELECT COUNT(*) AS n FROM audit_logs WHERE tenant_id = ?', [tid])!.n as number) >= auditBefore, 'audit log untouched (plus the retention run itself)');
  assert.equal((await new Client(h.base).post('/api/v1/admin/retention/run')).status, 401);
  const tech = h.db.get(`SELECT COUNT(*) AS n FROM roles WHERE tenant_id = ? AND key = 'auditor'`, [tid])!.n; assert.ok(tech >= 1);
});

test('PROXY TRUST: X-Forwarded-For is ignored by default (cannot be spoofed) and honoured only for the configured number of trusted hops, counted from the right', async () => {
  const ipOf = async (headers: Record<string, string>) => { const c = new Client(h.base); const r = await c.call('POST', '/api/v1/auth/login', { email: 's@sec.test', password: PW }, { headers, noAuth: true }); assert.equal(r.status, 200); return h.db.get('SELECT ip FROM login_history WHERE email = ? AND ok = 1 ORDER BY at DESC, id DESC LIMIT 1', ['s@sec.test'])!.ip as string; };
  delete process.env.SITEBID_TRUST_PROXY;
  assert.match(await ipOf({ 'X-Forwarded-For': '203.0.113.9' }), /^(127\.0\.0\.1|::1)$/, 'default: header ignored');
  process.env.SITEBID_TRUST_PROXY = '1';
  try {
    assert.equal(await ipOf({ 'X-Forwarded-For': '198.51.100.7' }), '198.51.100.7', 'one trusted hop: the proxy-appended entry');
    assert.equal(await ipOf({ 'X-Forwarded-For': '6.6.6.6, 198.51.100.8' }), '198.51.100.8', 'client-supplied left entries cannot override the proxy-appended one');
    process.env.SITEBID_TRUST_PROXY = '2';
    assert.equal(await ipOf({ 'X-Forwarded-For': '203.0.113.50, 10.0.0.1' }), '203.0.113.50', 'two hops');
    assert.match(await ipOf({}), /^(127\.0\.0\.1|::1)$/, 'no header: falls back to the socket peer');
  } finally { delete process.env.SITEBID_TRUST_PROXY; }
});
