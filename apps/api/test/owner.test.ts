import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Client, PW, registerTenant, startHarness, makePlatformOwner } from './helpers.ts';
import type { Harness } from './helpers.ts';
async function ok<T = any>(r: Promise<{ status: number; json: any }>): Promise<T> { const x = await r; if (x.status !== 200 && x.status !== 201) throw new Error(`unexpected ${x.status}: ${JSON.stringify(x.json).slice(0, 300)}`); return x.json; }
import { totp } from '../src/crypto.ts';

let h: Harness; let OWNER: Client; let ownerSecret: string; let A: Client; let B: Client; let ta: string; let tb: string;
before(async () => {
  process.env.SITEBID_BILLING_SANDBOX_SECRET = 'test-sandbox-secret'; h = await startHarness();
  A = await registerTenant(h, 'Alpha Washing', 'a@alpha.test'); B = await registerTenant(h, 'Beta Cleaning', 'b@beta.test');
  ta = (await A.get('/api/v1/auth/me')).json.tenant.id; tb = (await B.get('/api/v1/auth/me')).json.tenant.id;
  const base = await registerTenant(h, 'Operator HQ', 'owner@op.test'); const o = await makePlatformOwner(h, 'owner@op.test', base); OWNER = o.client; ownerSecret = o.secret;
});
after(async () => { delete process.env.SITEBID_BILLING_SANDBOX_SECRET; await h.close(); });

const ownerRoutes = ['/api/v1/platform/overview', '/api/v1/platform/tenants', '/api/v1/platform/plans', '/api/v1/platform/subscriptions', '/api/v1/platform/payments', '/api/v1/platform/billing/events', '/api/v1/platform/billing/providers', '/api/v1/platform/billing/reconciliation', '/api/v1/platform/settings', '/api/v1/platform/monitoring', '/api/v1/platform/security/alerts', '/api/v1/platform/security/logins', '/api/v1/platform/audit', '/api/v1/platform/owner/security', '/api/v1/platform/tickets', '/api/v1/platform/content', '/api/v1/platform/analytics/growth'];

test('OWNER AUTHORIZATION: customers (owner/admin role of a workspace) and anonymous callers cannot reach any owner endpoint; the owner needs MFA', async () => {
  const anon = new Client(h.base);
  for (const r of ownerRoutes) {
    assert.equal((await anon.get(r)).status, 401, `anonymous ${r}`);
    assert.equal((await A.get(r)).status, 403, `workspace owner ${r}`);
    assert.equal((await OWNER.get(r)).status, 200, `platform owner ${r}`);
  }
  for (const [m, r] of [['POST', `/api/v1/platform/tenants/${tb}/suspend`], ['POST', '/api/v1/platform/plans'], ['POST', '/api/v1/platform/settings/maintenance'], ['POST', `/api/v1/platform/tenants/${tb}/purge`], ['POST', `/api/v1/platform/tenants/${tb}/close`], ['POST', '/api/v1/platform/billing/sandbox/simulate'], ['POST', '/api/v1/platform/notifications/broadcast']] as const) assert.equal((await A.call(m, r, {})).status, 403, `${m} ${r}`);
  // a customer cannot make themselves owner by any registered path
  assert.equal((await A.patch('/api/v1/admin/tenant', { is_platform_admin: true })).status, 422);
  { const r = await new Client(h.base).call('POST', '/api/v1/auth/register', { company: 'Sneaky', name: 'x', email: 'sneaky@x.test', password: PW, is_platform_admin: true, role: 'owner' }, { noAuth: true }); assert.equal(r.status, 201); assert.equal(h.db.get('SELECT is_platform_admin AS p FROM users WHERE email = ?', ['sneaky@x.test'])!.p, 0, 'public registration can never grant owner privileges'); }
  // API keys never grant platform access
  const key = (await ok(A.post('/api/v1/admin/api-keys', { name: 'k', scopes: ['customers:read'] }))).key; const k = new Client(h.base); k.token = key;
  assert.equal((await k.get('/api/v1/platform/overview')).status, 403);
  // owner without MFA in the session is refused even though the flag is set
  const c2 = await registerTenant(h, 'Nomfa', 'nomfa@op.test'); h.db.run(`UPDATE users SET is_platform_admin = 1 WHERE email = 'nomfa@op.test'`);
  const r = await c2.get('/api/v1/platform/overview'); assert.equal(r.status, 403); assert.equal(r.json.error.code, 'OWNER_MFA_REQUIRED');
  // owner cannot disable MFA
  assert.equal((await OWNER.post('/api/v1/auth/mfa/disable', { password: PW, code: totp(ownerSecret) })).status, 403);
  // every mutation above is audited with the owner as actor
  await ok(OWNER.post(`/api/v1/platform/tenants/${tb}/flags`, { key: 'ai_agents', enabled: true }));
  assert.ok((await ok(OWNER.get('/api/v1/platform/audit?kind=platform'))).data.some((x: any) => x.action === 'tenant.flag'));
});

test('OWNER: overview reports only real data; revenue is null without a live provider; tenant search/sort/paginate; tenant detail shows limits', async () => {
  const ov = await ok(OWNER.get('/api/v1/platform/overview'));
  const nTen = h.db.get('SELECT COUNT(*) AS n FROM tenants WHERE is_demo = 0')!.n as number; assert.equal(ov.tenants.total, nTen); assert.equal(ov.revenue.connected, false); assert.equal(ov.revenue.mrr, null); assert.equal(ov.churn.value, null); assert.equal(ov.billing_connected, false);
  assert.ok(ov.registrations.last_7_days >= 3 && ov.health.db === 'ok');
  const l = await ok(OWNER.get('/api/v1/platform/tenants?q=alpha&limit=10')); assert.equal(l.total, 1); assert.equal(l.data[0].name, 'Alpha Washing');
  const s = await ok(OWNER.get('/api/v1/platform/tenants?sort=name&dir=asc&limit=2&offset=1')); assert.equal(s.data.length, 2); assert.equal(s.total, nTen);
  assert.equal((await ok(OWNER.get("/api/v1/platform/tenants?q=%25"))).total, nTen, 'wildcards are escaped, not interpreted');
  const d = await ok(OWNER.get(`/api/v1/platform/tenants/${ta}/overview`)); assert.equal(d.tenant.name, 'Alpha Washing'); assert.equal(d.limits.users.used, 1); assert.ok(d.audit_chain.ok);
  assert.equal(JSON.stringify(d).includes('customers'), false, 'no customer business content in tenant detail');
  assert.equal((await OWNER.get('/api/v1/platform/tenants/' + '00000000-0000-0000-0000-000000000000/overview')).status, 404);
});

test('OWNER: plans can be created and priced (stored only), validated; downgrade is blocked when usage exceeds limits; manual subscription is not revenue', async () => {
  assert.equal((await OWNER.post('/api/v1/platform/plans', { key: 'Bad Key', name: 'x' })).status, 422);
  await ok(OWNER.post('/api/v1/platform/plans', { key: 'pro_plus', name: 'Pro Plus', max_users: 40, max_properties: 1000, max_storage_mb: 5000, trial_days: 21, price_monthly_minor: 9900, price_annual_minor: 99000, price_currency: 'EUR' }));
  assert.equal((await OWNER.patch('/api/v1/platform/plans/pro_plus', { price_monthly_minor: -5 })).status, 422);
  assert.equal((await OWNER.patch('/api/v1/platform/plans/pro_plus', { price_monthly_minor: 1000, price_currency: null })).status, 422, 'price needs a currency');
  assert.equal((await OWNER.patch('/api/v1/platform/plans/pro_plus', { not_a_field: 1 })).status, 422);
  const plans = (await ok(OWNER.get('/api/v1/platform/plans'))).data; assert.equal(plans.find((p: any) => p.key === 'pro_plus').price_monthly_minor, 9900);
  assert.equal(plans.find((p: any) => p.key === 'starter').price_monthly_minor, null, 'no default prices are invented');
  await ok(OWNER.post('/api/v1/platform/plans', { key: 'tiny', name: 'Tiny', max_users: 1, max_properties: 1 }));
  for (let i = 0; i < 2; i++) await ok(A.post('/api/v1/customers', { name: 'c' + i }));
  const cust = (await A.get('/api/v1/customers')).json.data[0]; await ok(A.post('/api/v1/properties', { customer_id: cust.id, name: 'P1', address: '4417 a' })); await ok(A.post('/api/v1/properties', { customer_id: cust.id, name: 'P2', address: '4418 a' }));
  const blocked = await OWNER.post(`/api/v1/platform/tenants/${ta}/subscription`, { plan_key: 'tiny', reason: 'test' }); assert.equal(blocked.status, 409); assert.ok(blocked.json.error.details.violations.length >= 1);
  assert.equal((await OWNER.post(`/api/v1/platform/tenants/${ta}/subscription`, { plan_key: 'pro_plus' })).status, 422, 'reason is required');
  const up = await ok(OWNER.post(`/api/v1/platform/tenants/${ta}/subscription`, { plan_key: 'pro_plus', interval: 'year', reason: 'launch customer' })); assert.equal(up.kind, 'new');
  assert.equal((await ok(A.get('/api/v1/admin/plan'))).plan.key ?? 'pro_plus', 'pro_plus');
  const down = await ok(OWNER.post(`/api/v1/platform/tenants/${ta}/subscription`, { plan_key: 'tiny', reason: 'customer asked', force: true })); assert.equal(down.kind, 'downgrade');
  const ov = await ok(OWNER.get('/api/v1/platform/overview')); assert.equal(ov.revenue.mrr, null, 'manual assignments are not revenue');
  const subs = (await ok(OWNER.get('/api/v1/platform/subscriptions?provider=manual'))).data; assert.equal(subs.length, 1);
  assert.equal((await ok(A.get('/api/v1/admin/billing'))).billing_enabled, false);
  const can = await ok(OWNER.post(`/api/v1/platform/subscriptions/${subs[0].id}/cancel`, { reason: 'end', at_period_end: true })); assert.ok(can.effective);
  const rn = await ok(OWNER.post('/api/v1/platform/billing/run-renewals', {})); assert.equal(rn.renewed + rn.ended, 0, 'nothing due yet');
  h.db.run(`UPDATE subscriptions SET current_period_end = ? WHERE id = ?`, ['2000-01-01T00:00:00.000Z', subs[0].id]); assert.equal((await ok(OWNER.post('/api/v1/platform/billing/run-renewals', {}))).ended, 1);
});

test('BILLING: sandbox webhooks verify signatures, are idempotent, drive the subscription lifecycle, and never count as revenue', async () => {
  const send = async (ev: any, sig?: string) => { const raw = JSON.stringify(ev); const s = sig ?? 'sha256=' + createHmac('sha256', 'test-sandbox-secret').update(raw).digest('hex'); return new Client(h.base).call('POST', '/api/v1/billing/webhook/sandbox', undefined, { rawBody: Buffer.from(raw), headers: { 'content-type': 'application/json', 'x-sandbox-signature': s }, noAuth: true }); };
  const ev = { id: 'evt_1', type: 'subscription.created', tenant_id: tb, plan_key: 'professional', interval: 'month', provider_subscription_id: 'sub_B1', status: 'active', period_start: '2026-12-01T00:00:00.000Z', period_end: '2027-01-01T00:00:00.000Z' };
  assert.equal((await send(ev, 'sha256=00')).status, 401, 'bad signature refused');
  assert.equal((await new Client(h.base).call('POST', '/api/v1/billing/webhook/nope', undefined, { rawBody: Buffer.from('{}'), noAuth: true })).status, 404);
  const r1 = await send(ev); assert.equal(r1.status, 200); assert.equal(r1.json.status, 'processed');
  assert.equal((await send(ev)).json.status, 'duplicate', 'replay is a no-op');
  assert.equal(h.db.get('SELECT COUNT(*) AS n FROM subscriptions WHERE tenant_id = ?', [tb])!.n, 1);
  const paid = { id: 'evt_2', type: 'invoice.paid', tenant_id: tb, provider_subscription_id: 'sub_B1', provider_payment_id: 'pay_1', amount_minor: 4900, currency: 'USD', period_start: '2027-01-01T00:00:00.000Z', period_end: '2027-02-01T00:00:00.000Z' };
  assert.equal((await send(paid)).json.status, 'processed'); assert.equal((await send({ ...paid, id: 'evt_2b' })).json.status, 'ignored', 'same provider payment id twice is not double-recorded');
  const failed = { id: 'evt_3', type: 'invoice.payment_failed', tenant_id: tb, provider_subscription_id: 'sub_B1', provider_payment_id: 'pay_2', amount_minor: 4900, currency: 'USD', failure_reason: 'card_declined' };
  assert.equal((await send(failed)).json.status, 'processed'); assert.equal(h.db.get('SELECT status FROM subscriptions WHERE tenant_id = ?', [tb])!.status, 'past_due');
  assert.equal((await send({ ...paid, id: 'evt_4', provider_payment_id: 'pay_3' })).json.status, 'processed'); assert.equal(h.db.get('SELECT status FROM subscriptions WHERE tenant_id = ?', [tb])!.status, 'active', 'a later successful payment recovers past_due');
  // validation and failure handling
  assert.equal((await send({ id: 'evt_5', type: 'invoice.paid', tenant_id: tb, provider_subscription_id: 'sub_B1', provider_payment_id: 'pay_9', amount_minor: -1, currency: 'USD' })).json.status, 'failed');
  assert.equal((await send({ id: 'evt_6', type: 'invoice.paid', tenant_id: tb, provider_subscription_id: 'sub_missing', provider_payment_id: 'pay_10', amount_minor: 1, currency: 'USD' })).json.status, 'failed');
  assert.equal((await send({ id: 'evt_7', type: 'subscription.created', tenant_id: '00000000-0000-0000-0000-000000000000', plan_key: 'professional', provider_subscription_id: 's' })).json.status, 'ignored');
  assert.equal((await send({ id: 'evt_8', type: 'subscription.created', tenant_id: tb, plan_key: 'nonexistent', provider_subscription_id: 'sub_X' })).json.status, 'failed');
  // refunds via the owner (sandbox only) cannot exceed the payment
  const pays = (await ok(OWNER.get('/api/v1/platform/payments'))).data; const p1 = pays.find((p: any) => p.provider_payment_id === 'pay_1'); assert.ok(p1.receipt_number?.startsWith('R-')); assert.equal(p1.is_sandbox, 1);
  assert.equal((await OWNER.post(`/api/v1/platform/payments/${p1.id}/refund`, { amount_minor: 99999 })).status, 422);
  await ok(OWNER.post(`/api/v1/platform/payments/${p1.id}/refund`, { amount_minor: 4900 })); assert.equal(h.db.get('SELECT status FROM platform_payments WHERE id = ?', [p1.id])!.status, 'refunded');
  const csv = await OWNER.get('/api/v1/platform/payments?format=csv'); assert.equal(csv.status, 200); assert.match(csv.buf!.toString(), /^id,tenant_name,/);
  // sandbox rows never count as revenue
  const ov = await ok(OWNER.get('/api/v1/platform/overview')); assert.equal(ov.revenue.mrr, null); assert.ok(ov.subscriptions.sandbox_subscriptions_excluded >= 1);
  const rec = await ok(OWNER.get('/api/v1/platform/billing/reconciliation')); assert.ok(rec.events_needing_attention.length >= 1 && Array.isArray(rec.totals_by_currency));
  // simulator uses the same path
  const sim = await ok(OWNER.post('/api/v1/platform/billing/sandbox/simulate', { event: { id: 'sim_1', type: 'subscription.canceled', tenant_id: tb, provider_subscription_id: 'sub_B1' } })); assert.equal(sim.status, 'processed'); assert.equal(h.db.get('SELECT status FROM subscriptions WHERE tenant_id = ?', [tb])!.status, 'canceled');
  assert.equal((await ok(OWNER.post('/api/v1/platform/billing/sandbox/simulate', { event: { id: 'sim_1', type: 'subscription.canceled', tenant_id: tb, provider_subscription_id: 'sub_B1' } }))).status, 'duplicate');
  // a non-sandbox subscription would produce real MRR: computed only from priced provider-backed rows (inserted directly: no live adapter exists to create one)
  h.db.run(`INSERT INTO subscriptions (id,tenant_id,plan_key,status,billing_interval,provider,provider_subscription_id,is_sandbox,created_at,updated_at) VALUES ('s-real',?,?, 'active','year','acme_pay','x1',0,?,?)`, [ta, 'pro_plus', new Date().toISOString(), new Date().toISOString()]);
  const ov2 = await ok(OWNER.get('/api/v1/platform/overview')); assert.equal(ov2.revenue.connected, true); assert.equal(ov2.revenue.mrr.EUR, 8250); assert.equal(ov2.revenue.arr.EUR, 99000);
  h.db.run(`DELETE FROM subscriptions WHERE id = 's-real'`);
  // live-provider operations are refused honestly
  const live = (await ok(OWNER.get('/api/v1/platform/billing/providers'))); assert.equal(live.live_billing_connected, false); assert.ok(live.data.some((p: any) => p.name === 'stripe' && p.status === 'NOT IMPLEMENTED'));
});

test('OWNER: trial expiry suspends only expired, unsubscribed, non-demo trials', async () => {
  const C = await registerTenant(h, 'Gamma Trial', 'g@gamma.test'); const tc = (await C.get('/api/v1/auth/me')).json.tenant.id;
  h.db.run(`UPDATE tenants SET trial_ends_at = ? WHERE id = ?`, ['2020-01-01T00:00:00.000Z', tc]); h.db.run(`UPDATE tenants SET trial_ends_at = ? WHERE id = ?`, ['2020-01-01T00:00:00.000Z', tb]);
  const r = await ok(OWNER.post('/api/v1/platform/billing/expire-trials', {})); assert.ok(r.suspended.some((x: any) => x.id === tc)); assert.ok(!r.suspended.some((x: any) => x.id === tb), 'tenants with a subscription row are untouched');
  assert.equal(h.db.get('SELECT status FROM tenants WHERE id = ?', [tc])!.status, 'suspended');
});

test('OWNER: support tickets (tenant side isolated, internal notes hidden), settings, maintenance mode, broadcast, close+purge', async () => {
  const t = await ok(A.post('/api/v1/support/tickets', { subject: 'Cannot export', body: 'Help', category: 'data' }));
  assert.equal((await A.get('/api/v1/support/tickets')).json.data.length, 1); assert.equal((await B.get('/api/v1/support/tickets')).json.data.length, 0);
  assert.equal((await B.get(`/api/v1/support/tickets/${t.id}`)).status, 404); assert.equal((await B.post(`/api/v1/support/tickets/${t.id}/messages`, { body: 'x' })).status, 404);
  await ok(OWNER.post(`/api/v1/platform/tickets/${t.id}/messages`, { body: 'internal: check logs', kind: 'internal_note' })); await ok(OWNER.post(`/api/v1/platform/tickets/${t.id}/messages`, { body: 'We are on it' }));
  const mine = await ok(A.get(`/api/v1/support/tickets/${t.id}`)); assert.equal(mine.messages.length, 2); assert.ok(!JSON.stringify(mine).includes('internal: check logs'));
  assert.equal((await ok(OWNER.get(`/api/v1/platform/tickets/${t.id}`))).messages.length, 3);
  await ok(OWNER.patch(`/api/v1/platform/tickets/${t.id}`, { status: 'resolved', priority: 'high' })); assert.equal((await OWNER.patch(`/api/v1/platform/tickets/${t.id}`, { status: 'weird' })).status, 422);
  assert.equal((await ok(OWNER.get('/api/v1/platform/tickets-stats'))).avg_resolution_hours.sample, 1);
  // settings validation + registration switch
  assert.equal((await OWNER.post('/api/v1/platform/settings/unknown', { value: 1 })).status, 422); assert.equal((await OWNER.post('/api/v1/platform/settings/registration_open', { value: 'no' })).status, 422);
  await ok(OWNER.post('/api/v1/platform/settings/registration_open', { value: false })); assert.equal((await new Client(h.base).call('POST', '/api/v1/auth/register', { company: 'Late', name: 'L', email: 'late@x.test', password: PW }, { noAuth: true })).status, 403); await ok(OWNER.post('/api/v1/platform/settings/registration_open', { value: true }));
  // maintenance: customers get 503, owner keeps working, health stays up
  await ok(OWNER.post('/api/v1/platform/settings/maintenance', { value: { on: true, message: 'Upgrading' } }));
  const m = await A.get('/api/v1/customers'); assert.equal(m.status, 503); assert.equal(m.json.error.code, 'MAINTENANCE'); assert.equal((await OWNER.get('/api/v1/platform/overview')).status, 200); assert.equal((await new Client(h.base).get('/api/v1/health')).status, 200);
  await ok(OWNER.post('/api/v1/platform/settings/maintenance', { value: { on: false } })); assert.equal((await A.get('/api/v1/customers')).status, 200);
  // broadcast reaches workspace owners only
  const b = await ok(OWNER.post('/api/v1/platform/notifications/broadcast', { title: 'Planned downtime', body: 'Sunday 02:00', tenant_ids: [ta] })); assert.equal(b.delivered_to, 1);
  assert.ok((await A.get('/api/v1/notifications')).json.data.some((n: any) => n.title === 'Planned downtime')); assert.ok(!(await B.get('/api/v1/notifications')).json.data.some((n: any) => n.title === 'Planned downtime'));
  // safe deletion: close needs the slug, purge only closed tenants, billing/support history retained
  const slug = h.db.get('SELECT slug FROM tenants WHERE id = ?', [tb])!.slug as string;
  assert.equal((await OWNER.post(`/api/v1/platform/tenants/${tb}/close`, { confirm_slug: 'wrong', reason: 'x' })).status, 422);   assert.ok((await OWNER.post(`/api/v1/platform/tenants/${tb}/purge`, { confirm: slug })).status >= 400, 'open tenants cannot be purged');
  await ok(OWNER.post(`/api/v1/platform/tenants/${tb}/close`, { confirm_slug: slug, reason: 'customer request' })); assert.equal((await B.get('/api/v1/customers')).status === 200, false);
  await ok(OWNER.post(`/api/v1/platform/tenants/${tb}/purge`, { confirm: slug }));
  assert.equal(h.db.get('SELECT COUNT(*) AS n FROM customers WHERE tenant_id = ?', [tb])!.n, 0); assert.ok(h.db.get('SELECT COUNT(*) AS n FROM platform_payments WHERE tenant_id = ?', [tb])!.n >= 1, 'payment history is retained');
  assert.ok((await ok(OWNER.get(`/api/v1/platform/tenants/${ta}/history`))).data.length >= 1);
});
