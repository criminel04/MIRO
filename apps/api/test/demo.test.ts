import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';

let h: Harness; let A: Client;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Real Co', 'r@real.test'); });
after(async () => { await h.close(); });

test('demo workspace is fictional, separate, flagged, built through real business rules; reset only for demo tenants', async () => {
  const realId = (await A.get('/api/v1/auth/me')).json.tenant.id; await A.post('/api/v1/customers', { name: 'Real Customer' });
  const r = await A.post('/api/v1/demo/create'); assert.equal(r.status, 201, JSON.stringify(r.json)); const demoId = r.json.tenant_id; assert.notEqual(demoId, realId);
  const sw = await A.post('/api/v1/auth/switch-tenant', { tenant_id: demoId }); assert.equal(sw.status, 200); A.token = sw.json.token ?? A.token;
  const me = (await A.get('/api/v1/auth/me')).json; assert.ok(me.tenant.is_demo); assert.match(me.tenant.name, /DEMO.*fictional/);
  const cs = (await A.get('/api/v1/customers?limit=100')).json.data; assert.equal(cs.length, 5); assert.ok(!cs.some((c: any) => c.name === 'Real Customer')); assert.ok(h.db.all('SELECT is_demo FROM customers WHERE tenant_id = ?', [demoId]).every((x) => x.is_demo === 1));
  const n = (t: string) => h.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [demoId])!.n;
  assert.ok(n('properties') === 7 && n('zones') === 10 && n('estimate_versions') >= 4 && n('contracts') === 1 && n('contract_properties') === 3 && n('jobs') >= 1 && n('invoices') === 1 && n('payments') === 1 && n('employees') === 6 && n('equipment') === 3 && n('branches') === 2 && n('proposals') === 1 && n('workflows') === 2);
  assert.equal(h.db.get(`SELECT COUNT(*) n FROM jobs WHERE tenant_id = ? AND status = 'completed'`, [demoId])!.n, 1); assert.equal(h.db.get(`SELECT COUNT(*) n FROM jobs WHERE tenant_id = ? AND status = 'scheduled'`, [demoId])!.n, 1);
  assert.equal(h.db.get('SELECT status FROM invoices WHERE tenant_id = ?', [demoId])!.status, 'partial');
  const prof = (await A.get('/api/v1/reports/profitability?by=job')).json; assert.ok(prof.data?.length >= 1 || prof.rows?.length >= 1 || Object.keys(prof).length > 0);
  const stock = (await A.get('/api/v1/inventory/stock')).json.data; assert.equal(stock[0].on_hand, 10);
  // reset: fresh demo, old demo purged, real tenant untouched
  const rr = await A.post('/api/v1/demo/reset'); assert.equal(rr.status, 201, JSON.stringify(rr.json)); assert.notEqual(rr.json.tenant_id, demoId); assert.ok(rr.json.old_workspace_rows_deleted > 100);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ?', [demoId])!.n, 0);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ?', [realId])!.n, 1);
  // a real workspace cannot be reset
  const real = await registerTenant(h, 'Real Two', 'r2@real.test'); assert.equal((await real.post('/api/v1/demo/reset')).status, 403);
});
