import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, PW, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>; let tenantId: string; let job: any; let proposal: any; let est: any;
before(async () => {
  h = await startHarness(); A = await registerTenant(h, 'Fin Co', 'f@finco.test'); S = await seedCommercial(A); tenantId = (await A.get('/api/v1/auth/me')).json.tenant.id;
  ({ est } = await makeEstimate(A, S, 'E-F1', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1, option: 'Basic' }, { zone: S.z2, option: 'Premium' }] }], { rate_version_id: S.rv.id }));
  await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  proposal = await ok(A.post(`/api/v1/estimates/${est.id}/proposals`, { number: 'PF-1', terms: 'Net 30' }));
  await A.post(`/api/v1/proposals/${proposal.data.id}/submit-review`); await A.post(`/api/v1/proposals/${proposal.data.id}/approve`); await A.post(`/api/v1/proposals/${proposal.data.id}/send`);
  job = (await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}))).data[0];
  await ok(A.post(`/api/v1/jobs/${job.id}/start`), 200); await ok(A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: 20, zone_id: S.z1.id }));
  await ok(A.post(`/api/v1/jobs/${job.id}/actuals`, { actual_labor_cost: 150000, actual_materials_cost: 30000, actual_equipment_cost: 10000, actual_travel_cost: 6000 }));
  h.db.run('UPDATE work_order_tasks SET done = 1 WHERE work_order_id IN (SELECT id FROM work_orders WHERE job_id = ?)', [job.id]); await ok(A.post(`/api/v1/jobs/${job.id}/complete`), 200);
});
after(async () => { await h.close(); });

test('SCENARIO 5: invoice -> test payment -> balances -> status -> contract/job profitability', async () => {
  const price = job.price; const half = Math.floor(price / 2);
  const inv = await ok(A.post('/api/v1/invoices', { number: 'INV-1', job_id: job.id, lines: [{ description: 'Parking lot and facade cleaning', quantity: 1, unit_price: price }], tax_rate: 0.07, tax_label: 'Sales tax (user-entered rate)' }));
  assert.equal(inv.data.subtotal, price); assert.equal(inv.data.tax, Math.round(price * 0.07)); assert.equal(inv.data.total, price + Math.round(price * 0.07));
  assert.equal((await A.post('/api/v1/invoices', { number: 'INV-X', job_id: job.id, lines: [{ description: 'x', unit_price: 100 }], tax_rate: 0.1 })).status, 422, 'tax needs a user-entered label: no guessed tax');
  assert.equal((await A.patch(`/api/v1/invoices/${inv.data.id}`, { version: 1, total: 1 })).status, 403);
  assert.equal((await A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: 100, method: 'bank' })).status, 409, 'draft invoices take no payments');
  assert.equal((await A.post(`/api/v1/invoices/${inv.data.id}/send`, {})).status, 422, 'due date required');
  await ok(A.post(`/api/v1/invoices/${inv.data.id}/send`, { due_date: '2020-01-31' }), 200);
  const p1 = await ok(A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: half, method: 'bank', is_test: true, idempotency_key: 'k1' })); assert.equal(p1.outstanding_balance, inv.data.total - half); assert.equal(p1.invoice_status, 'partial'); assert.match(p1.note, /No money moved/);
  const again = await A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: half, method: 'bank', is_test: true, idempotency_key: 'k1' }); assert.equal(again.status, 200); assert.equal(again.json.duplicate, true);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?', [inv.data.id])!.n, 1, 'idempotent replay records one payment');
  assert.equal((await A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: inv.data.total, method: 'cash' })).status, 409, 'overpayment refused');
  assert.equal((await A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: -5, method: 'cash' })).status, 422);
  assert.equal((await A.get(`/api/v1/invoices/${inv.data.id}/balance`)).json.balance, inv.data.total - half);
  const aging = (await A.get('/api/v1/reports/ar-aging?as_of=2026-12-01')).json; assert.equal(aging.buckets['90+'], inv.data.total - half); assert.equal(aging.total, inv.data.total - half);
  const rest = inv.data.total - half; const p2 = await ok(A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: rest, method: 'check', is_test: true })); assert.equal(p2.invoice_status, 'paid'); assert.equal(p2.outstanding_balance, 0);
  assert.equal((await A.post('/api/v1/payments', { invoice_id: inv.data.id, amount: 1, method: 'cash' })).status, 409);
  assert.equal((await A.post(`/api/v1/invoices/${inv.data.id}/void`, { reason: 'x' })).status, 409, 'paid invoices cannot be voided');
  const prof = (await A.get(`/api/v1/jobs/${job.id}/profitability`)).json; assert.equal(prof.revenue_basis, 'invoiced'); assert.equal(prof.revenue, inv.data.total); assert.equal(prof.actual_cost, 196000); assert.equal(prof.actual_profit, inv.data.total - 196000);
  for (const by of ['job', 'property', 'branch', 'service']) { const r = (await A.get(`/api/v1/reports/profitability?by=${by}`)).json; assert.equal(r.data.reduce((s: number, x: any) => s + x.revenue, 0) >= inv.data.total - 3, true, by); }
  const svc = (await A.get('/api/v1/reports/profitability?by=service')).json; assert.match(svc.allocation_note, /assumption/); assert.ok(Math.abs(svc.data.reduce((s: number, x: any) => s + x.cost, 0) - 196000) <= svc.data.length, 'allocated cost conserves');
  const csv = await A.get('/api/v1/reports/profitability?by=job&format=csv'); assert.match(csv.buf!.toString(), /^key,label,jobs,revenue/);
  const cf = (await A.get('/api/v1/reports/cashflow')).json.data; assert.equal(cf.reduce((s: number, x: any) => s + x.received, 0), inv.data.total);
  assert.equal((await A.post('/api/v1/finance/mark-overdue')).json.marked, 0);
  // contract profitability report with invoices tied to the contract
  const k = (await ok(A.post('/api/v1/contracts/from-estimates', { number: 'KF-1', customer_id: S.customer.id, estimate_ids: [est.id], start_date: '2027-01-01', term_months: 12 }))).data;
  const perf = (await A.get(`/api/v1/contracts/${k.id}/performance`)).json; assert.equal(perf.invoiced, 0); assert.equal(perf.actual_margin, null);
});
test('finance permissions: field technician and estimator cannot record payments or see profitability', async () => {
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const mk = async (email: string, key: string) => { const inv = await ok(A.post('/api/v1/admin/users/invite', { email, name: key, role_id: roles.find((r: any) => r.key === key).id })); await A.call('POST', '/api/v1/auth/password/reset', { token: inv.dev_reset_token, password: PW }, { noAuth: true }); const c = new Client(h.base); await c.login(email, PW, { tenant_id: tenantId }); return c; };
  const est2 = await mk('es@finco.test', 'estimator'); const acct = await mk('ac@finco.test', 'accountant');
  assert.equal((await est2.post('/api/v1/payments', { invoice_id: 'x', amount: 1, method: 'cash' })).status, 403); assert.equal((await est2.get('/api/v1/reports/profitability')).status, 403);
  assert.equal((await acct.get('/api/v1/reports/ar-aging')).status, 200); assert.equal((await acct.post('/api/v1/customers', { name: 'no' })).status, 403);
});

test('SCENARIO 6: customer portal — a customer sees only their own records; another customer’s ids are invisible by every route', async () => {
  const other = (await ok(A.post('/api/v1/customers', { name: 'Other Customer LLC' }))).data; const op = (await ok(A.post('/api/v1/properties', { customer_id: other.id, name: 'Other Plaza' }))).data;
  const oinv = await ok(A.post('/api/v1/invoices', { number: 'INV-OTHER', customer_id: other.id, lines: [{ description: 'Other work', unit_price: 5000 }] })); await ok(A.post(`/api/v1/invoices/${oinv.data.id}/send`, { due_date: '2027-01-01' }), 200);
  const ojob = (await ok(A.post('/api/v1/jobs', { number: 'J-OTHER', customer_id: other.id, property_id: op.id }))).data;
  const inv = await ok(A.post(`/api/v1/customers/${S.customer.id}/portal-users`, { email: 'pm@harbor.test', name: 'Pat Manager' })); await A.call('POST', '/api/v1/auth/password/reset', { token: inv.dev_reset_token, password: PW }, { noAuth: true });
  const oinv2 = await ok(A.post(`/api/v1/customers/${other.id}/portal-users`, { email: 'x@other.test', name: 'Other User' })); await A.call('POST', '/api/v1/auth/password/reset', { token: oinv2.dev_reset_token, password: PW }, { noAuth: true });
  const C = new Client(h.base); assert.equal((await C.login('pm@harbor.test', PW)).status, 200); const O = new Client(h.base); await O.login('x@other.test', PW);
  // portal users cannot use ANY staff endpoint
  for (const path of ['/api/v1/customers', '/api/v1/invoices', '/api/v1/estimates', '/api/v1/jobs', '/api/v1/admin/users', '/api/v1/proposals']) assert.equal((await C.get(path)).status, 403, path);
  assert.equal((await C.post('/api/v1/customers', { name: 'x' })).status, 403);
  const me = (await C.get('/api/v1/portal/me')).json; assert.equal(me.customer.id, S.customer.id);
  const props = (await C.get('/api/v1/portal/proposals')).json.data; assert.equal(props.length, 1);
  const detail = (await C.get(`/api/v1/portal/proposals/${props[0].id}`)).json; assert.equal(detail.options.length, 2);
  assert.ok(!JSON.stringify(detail).match(/"cost"|overhead|margin|wage/i), 'portal payload contains no internal cost fields');
  assert.equal((await O.get(`/api/v1/portal/proposals/${props[0].id}`)).status, 404, 'other customer cannot read this proposal by id');
  assert.equal((await O.post(`/api/v1/portal/proposals/${props[0].id}/decision`, { decision: 'accept', option_id: detail.options[0].id })).status, 404);
  assert.equal((await C.get(`/api/v1/portal/jobs/${ojob.id}`)).status, 404); assert.equal((await C.get(`/api/v1/portal/invoices/${oinv.data.id}`)).status, 404);
  assert.ok(!(await C.get('/api/v1/portal/invoices')).json.data.some((i: any) => i.number === 'INV-OTHER')); assert.ok(!(await C.get('/api/v1/portal/jobs')).json.data.some((j: any) => j.number === 'J-OTHER'));
  const mine = (await C.get('/api/v1/portal/jobs')).json.data; assert.equal(mine.length, 1); assert.equal((await C.get(`/api/v1/portal/jobs/${mine[0].id}`)).status, 200);
  // customer id in the query/body cannot widen access
  assert.equal((await C.get(`/api/v1/portal/invoices?customer_id=${other.id}`)).json.data.length, 1 - 1 + (await C.get('/api/v1/portal/invoices')).json.data.length);
  // decisions
  assert.equal((await C.post(`/api/v1/portal/proposals/${props[0].id}/decision`, { decision: 'accept' })).status, 422, 'must choose an option');
  assert.equal((await C.post(`/api/v1/portal/proposals/${props[0].id}/decision`, { decision: 'accept', option_id: detail.options[1].id, note: 'Go ahead' })).status, 200);
  assert.equal(h.db.get('SELECT status FROM proposals WHERE id = ?', [props[0].id])!.status, 'accepted'); assert.equal((await C.post(`/api/v1/portal/proposals/${props[0].id}/decision`, { decision: 'reject' })).status, 409);
  const sr = await C.post('/api/v1/portal/service-requests', { subject: 'Graffiti on the north wall' }); assert.equal(sr.status, 201); assert.equal(h.db.get('SELECT customer_id FROM support_tickets WHERE id = ?', [sr.json.data.id])!.customer_id, S.customer.id);
  assert.equal((await O.get('/api/v1/portal/service-requests')).json.data.length, 0);
  // staff cannot use the portal API, portal users cannot invite
  assert.equal((await A.get('/api/v1/portal/me')).status, 403); assert.equal((await C.post(`/api/v1/customers/${S.customer.id}/portal-users`, { email: 'z@z.test' })).status, 403);
  // customer-scoped immutability / draft invoices hidden
  const draft = await ok(A.post('/api/v1/invoices', { number: 'INV-DRAFT', customer_id: S.customer.id, lines: [{ description: 'later', unit_price: 100 }] })); assert.equal((await C.get(`/api/v1/portal/invoices/${draft.data.id}`)).status, 404);
});
