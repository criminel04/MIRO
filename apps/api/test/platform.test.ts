import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness, makePlatformOwner, PW } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { ok } from './fixtures.ts';

let h: Harness; let A: Client; let ROOT: Client; let tid: string;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Plan Co', 'p@plan.test'); tid = (await A.get('/api/v1/auth/me')).json.tenant.id; ROOT = await registerTenant(h, 'Operator Co', 'root@op.test'); ROOT = (await makePlatformOwner(h, 'root@op.test', ROOT)).client; });
after(async () => { await h.close(); });

test('platform console is closed to company users, open to platform admins; suspension and purge rules', async () => {
  for (const [m, p] of [['GET', '/api/v1/platform/tenants'], ['GET', '/api/v1/platform/plans'], ['GET', '/api/v1/platform/usage'], ['POST', `/api/v1/platform/tenants/${tid}/suspend`]] as const) assert.equal((await A.call(m, p, m === 'POST' ? { reason: 'x' } : undefined)).status, 403, p);
  const list = (await ROOT.get('/api/v1/platform/tenants')).json.data; assert.ok(list.length >= 2); assert.ok(!JSON.stringify(list).includes('Harbor'), 'metadata only');
  assert.equal((await ROOT.post(`/api/v1/platform/tenants/${tid}/suspend`, {})).status, 422, 'reason required');
  assert.equal((await ROOT.post(`/api/v1/platform/tenants/${tid}/suspend`, { reason: 'non-payment test' })).status, 200);
  assert.equal((await A.post('/api/v1/customers', { name: 'Nope' })).status === 201, false, 'suspended tenant cannot write');
  assert.equal((await ROOT.post(`/api/v1/platform/tenants/${tid}/purge`, { confirm: 'x' })).status, 409, 'only closed tenants');
  assert.equal((await ROOT.post(`/api/v1/platform/tenants/${tid}/reactivate`, { reason: 'ok' })).status, 200);
  assert.equal((await A.get('/api/v1/auth/me')).status, 200);
  assert.equal((await ROOT.get(`/api/v1/platform/tenants/${tid}`)).json.audit_chain.ok, true);
});
test('plans: limits enforced, no prices configurable, white-label gated by plan/flag, features resolved', async () => {
  assert.ok((await ROOT.get('/api/v1/platform/plans')).json.data.every((p: any) => p.price_note === 'Pricing not configured'));
  assert.equal((await ROOT.patch('/api/v1/platform/plans/starter', { price: 99 })).status, 422);
  assert.equal((await A.patch('/api/v1/admin/tenant', { brand_color: '#112233' })).status, 402, 'starter has no white-label');
  assert.equal((await ROOT.post(`/api/v1/platform/tenants/${tid}/flags`, { key: 'white_label', enabled: true })).status, 200);
  assert.equal((await A.patch('/api/v1/admin/tenant', { brand_color: '#112233' })).status, 200);
  assert.equal((await A.patch('/api/v1/admin/tenant', { currency: 'usd' })).status, 422); assert.equal((await A.patch('/api/v1/admin/tenant', { timezone: 'Mars/Base' })).status, 422); assert.equal((await A.patch('/api/v1/admin/tenant', { currency: 'GBP', locale: 'en-GB', timezone: 'Europe/London' })).status, 200);
  assert.equal((await ROOT.patch('/api/v1/platform/plans/starter', { max_properties: 2 })).status, 200);
  await ok(A.post('/api/v1/customers', { name: 'C1' })); const c = (await A.get('/api/v1/customers')).json.data[0];
  await ok(A.post('/api/v1/properties', { customer_id: c.id, name: 'P1', address: 'a' })); await ok(A.post('/api/v1/properties', { customer_id: c.id, name: 'P2', address: 'a' }));
  const third = await A.post('/api/v1/properties', { customer_id: c.id, name: 'P3', address: 'a' }); assert.equal(third.status, 402); assert.equal(third.json.error.code, 'PLAN_LIMIT');
  assert.equal((await A.get('/api/v1/admin/plan')).json.usage.properties, 2);
  assert.equal((await A.get('/api/v1/features')).json.flags.white_label, true);
});
test('onboarding derives steps from data; usage analytics are opt-in and PII-free; openapi + i18n + health + content', async () => {
  const o = (await A.get('/api/v1/onboarding')).json; assert.equal(o.total, 10); assert.ok(o.steps.find((s: any) => s.key === 'property').done); assert.ok(!o.steps.find((s: any) => s.key === 'estimate').done);
  assert.equal((await A.post('/api/v1/onboarding/units/done')).status, 200); assert.equal((await A.post('/api/v1/onboarding/nope/done')).status, 404);
  const off = (await A.post('/api/v1/analytics/events', { event: 'estimate.created' })).json; assert.equal(off.recorded, false);
  await ROOT.post(`/api/v1/platform/tenants/${tid}/flags`, { key: 'usage_analytics', enabled: true });
  const on = (await A.post('/api/v1/analytics/events', { event: 'estimate.created', props: { count: 3, email: 'x@y.z', customer_name: 'Bob', plan: 'a'.repeat(60) } })).json; assert.deepEqual(on.stored_props, ['count']); assert.equal((await A.post('/api/v1/analytics/events', { event: 'Bad Event!' })).status, 422);
  const spec = (await new Client(h.base).get('/api/v1/openapi.json')).json; assert.equal(spec.openapi, '3.0.3'); assert.ok(spec.paths['/api/v1/estimates/{id}/calculate'].post['x-auth'] === 'tenant' && spec.paths['/api/v1/leads/scoring-rules'].get['x-permission'] === 'leads:read'); assert.ok(Object.values<any>(spec.paths).reduce((n: number, p: any) => n + Object.keys(p).length, 0) > 300); assert.ok(spec.components.schemas.customers.properties.name);
  const i18n = (await new Client(h.base).get('/api/v1/i18n/config')).json; assert.ok(i18n.locales.find((l: any) => l.code === 'ar').rtl); assert.match(i18n.locales.find((l: any) => l.code === 'fr-FR').status, /not translated/);
  assert.equal((await new Client(h.base).get('/api/v1/health')).json.status, 'ok');
  assert.ok((await A.get('/api/v1/content/knowledge?q=offline')).json.data.length >= 1); assert.equal((await new Client(h.base).get('/api/v1/content/changelog')).status, 401);
  assert.equal((await ROOT.post('/api/v1/platform/announcements', { title: 'Maintenance', body: 'x' })).status, 201); assert.equal((await A.post('/api/v1/platform/announcements', { title: 'x', body: 'y' })).status, 403); assert.equal((await A.get('/api/v1/content/announcements')).json.data.length, 1);
});
