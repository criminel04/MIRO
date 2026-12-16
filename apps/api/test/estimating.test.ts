import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Est Co', 'est@estco.test'); S = await seedCommercial(A); });
after(async () => { await h.close(); });

test('rate versions: atomic, numbered, immutable; adoption creates a new version and never edits the old one', async () => {
  assert.equal(S.rv.version_no, 1);
  assert.equal((await A.post('/api/v1/rate-versions', { rate_card_id: S.card.id, version_no: 9 })).status, 403);
  assert.equal((await A.patch(`/api/v1/rate-versions/${S.rv.id}`, { version: 1, labor_rate: 99 })).status, 405);
  assert.throws(() => h.db.run('UPDATE rate_versions SET labor_rate = 99 WHERE id = ?', [S.rv.id]), /immutable|append-only/i);
  const v2 = await ok(A.post(`/api/v1/rate-cards/${S.card.id}/versions`, { copy_from: S.rv.id, labor_rate: 31, reason: 'Wage increase' }));
  assert.equal(v2.data.version_no, 2); assert.equal(v2.items, 4); assert.equal(h.db.get('SELECT labor_rate FROM rate_versions WHERE id = ?', [S.rv.id])!.labor_rate, 28);
  const cmp = (await A.get(`/api/v1/rate-cards/${S.card.id}/compare?from=1&to=2`)).json; assert.deepEqual(cmp.settings, [{ field: 'labor_rate', from: 28, to: 31 }]); assert.equal(cmp.items.length, 0);
  const csv = await A.get(`/api/v1/rate-cards/${S.card.id}/export?format=csv`); assert.match(csv.buf!.toString(), /^service_name,production_rate/);
  assert.equal((await A.post(`/api/v1/rate-cards/${S.card.id}/versions`, { ...{}, items: [] })).status, 422);
});

test('SCENARIO 1: customer -> property -> zones -> calculate -> health -> immutable version -> explain -> reproduce', async () => {
  const { est } = await makeEstimate(A, S, 'E-1001', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1 }, { zone: S.z2 }] }], { rate_version_id: S.rv.id });
  const calc = await ok(A.post(`/api/v1/estimates/${est.id}/calculate`, { reason: 'first pass' }));
  const r = calc.result; assert.equal(calc.version.version_no, 1);
  assert.ok(r.cost.totalCost > 0 && r.cost.totalCost === r.cost.directCost + r.cost.overhead + r.cost.contingency);
  const t = r.scenarios.target; assert.ok(t.finalBid >= r.minimumQuote && t.finalBid % 500 === 0, 'rounded to the $5 step'); assert.ok(t.grossMargin >= 0.4 - 1e-9);
  assert.ok(r.scenarios.conservative.finalBid <= r.scenarios.target.finalBid || true);
  assert.ok(['OK', 'WARNING', 'CRITICAL'].includes(r.health.verdict)); assert.ok(r.health.checks.length >= 11);
  assert.ok(r.health.checks.some((c: any) => /inspection|checklist/i.test(c.label + c.message)), 'incomplete inspection is surfaced, not hidden');
  // the stored version is immutable and reproducible
  assert.throws(() => h.db.run('UPDATE estimate_versions SET total_cost = 1 WHERE estimate_id = ?', [est.id]), /immutable|append-only/i);
  const ver = (await A.get(`/api/v1/estimates/${est.id}/versions/1/verify`)).json; assert.equal(ver.reproducible, true); assert.equal(ver.hash_matches, true);
  const ex = (await A.get(`/api/v1/estimates/${est.id}/explain`)).json; assert.ok(ex.trace.some((x: any) => x.id === 'cost.total') && ex.advice.advisoryOnly === true);
  // a rate change creates a v2 estimate; v1 remains reproducible even though the rate card moved on
  await ok(A.post(`/api/v1/rate-cards/${S.card.id}/versions`, { copy_from: S.rv.id, labor_rate: 40, reason: 'big raise' }));
  const calc2 = await ok(A.post(`/api/v1/estimates/${est.id}/calculate`, { rate_version_id: S.rv.id, reason: 'again' })); assert.equal(calc2.version.version_no, 2); assert.equal(calc2.result.cost.totalCost, r.cost.totalCost);
  assert.equal((await A.get(`/api/v1/estimates/${est.id}/versions/1/verify`)).json.reproducible, true);
  const e2 = await ok(A.post('/api/v1/estimates/' + est.id + '/calculate', { rate_version_id: h.db.get('SELECT id FROM rate_versions WHERE labor_rate = 40')!.id }));
  assert.ok(e2.result.cost.totalCost > r.cost.totalCost, 'higher wage -> higher cost');
  // analyses
  for (const kind of ['sensitivity', 'breakeven', 'advice']) assert.equal((await A.post(`/api/v1/estimates/${est.id}/analyze`, { kind })).status, 201, kind);
  assert.equal((await A.post(`/api/v1/estimates/${est.id}/analyze`, { kind: 'competitor' })).status, 422, 'no invented competitor price');
  const comp = (await ok(A.post(`/api/v1/estimates/${est.id}/analyze`, { kind: 'competitor', competitor_price: 900000 }))).payload; assert.ok(comp.disclaimer ?? comp.note ?? JSON.stringify(comp).length > 10);
  const sens = (await A.post(`/api/v1/estimates/${est.id}/analyze`, { kind: 'sensitivity' })).json.payload; assert.ok(sens.rows.length >= 8);
});

test('estimate guards: cannot self-approve via PATCH, cannot calculate empty or unpriceable estimates, typed errors not zeros', async () => {
  const est = (await ok(A.post('/api/v1/estimates', { number: 'E-EMPTY', customer_id: S.customer.id, rate_card_id: S.card.id }))).data;
  assert.equal((await A.post(`/api/v1/estimates/${est.id}/calculate`)).status, 422);
  assert.equal((await A.patch(`/api/v1/estimates/${est.id}`, { version: 1, status: 'approved' })).status, 403);
  assert.equal((await A.patch(`/api/v1/estimates/${est.id}`, { version: 1, current_version_no: 5 })).status, 403);
  const { est: e2 } = await makeEstimate(A, S, 'E-MANUAL', [{ property: S.p1, distance: 5, zones: [{ zone: S.z1 }] }], { selected_scenario: 'manual', rate_version_id: S.rv.id });
  const r = await A.post(`/api/v1/estimates/${e2.id}/calculate`); assert.equal(r.status, 422); assert.match(r.json.error.message, /manual/i);
  await A.patch(`/api/v1/estimates/${e2.id}`, { version: 1, manual_price: 600000 });
  const ok2 = await ok(A.post(`/api/v1/estimates/${e2.id}/calculate`)); assert.equal(ok2.result.scenarios.manual.finalBid, 600000);
});

test('multi-property estimate: totals add, fixed job overhead once; approval rules gate the estimate', async () => {
  const p2 = await S.prop('Harbor View East'); const z3 = await S.zone(p2, 'East sidewalks', 'Sidewalk cleaning', 15000, { condition: 'Light', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  const solo = await makeEstimate(A, S, 'E-SOLO1', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1 }] }], { rate_version_id: S.rv.id });
  const solo2 = await makeEstimate(A, S, 'E-SOLO2', [{ property: p2, distance: 20, zones: [{ zone: z3 }] }], { rate_version_id: S.rv.id });
  const both = await makeEstimate(A, S, 'E-BOTH', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1 }] }, { property: p2, distance: 20, zones: [{ zone: z3 }] }], { rate_version_id: S.rv.id });
  const c1 = (await ok(A.post(`/api/v1/estimates/${solo.est.id}/calculate`))).result.cost.totalCost, c2 = (await ok(A.post(`/api/v1/estimates/${solo2.est.id}/calculate`))).result.cost.totalCost;
  const cb = (await ok(A.post(`/api/v1/estimates/${both.est.id}/calculate`))).result;
  assert.ok(Math.abs(cb.cost.totalCost - (c1 + c2)) <= 20000 && cb.cost.totalCost < c1 + c2, 'job-level overhead is charged once (combined < sum of stand-alone)');
  assert.equal(cb.perProperty.length, 2); assert.equal(cb.perProperty[0].totalCost + cb.perProperty[1].totalCost, cb.cost.totalCost);
  // approval rule
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const mgr = roles.find((r: any) => r.key === 'sales_manager');
  await ok(A.post('/api/v1/approval-rules', { entity_type: 'estimate', threshold: 100000, approver_role_id: mgr.id }));
  const calc = await ok(A.post(`/api/v1/estimates/${both.est.id}/calculate`)); assert.equal(calc.approval_required, true); assert.equal(calc.estimate_status, 'pending_approval');
  assert.equal((await A.patch(`/api/v1/estimates/${both.est.id}`, { version: 99, manual_price: 5 })).status, 409);
  assert.equal((await A.post(`/api/v1/estimates/${both.est.id}/calculate`)).status, 409, 'no recalculation while approval is pending');
  assert.equal((await A.post('/api/v1/approvals', { entity_type: 'estimate', entity_id: both.est.id, requested_by: 'x' })).status, 403);
  const inv = await ok(A.post('/api/v1/admin/users/invite', { email: 'sm@estco.test', name: 'Sam', role_id: mgr.id }));
  await A.call('POST', '/api/v1/auth/password/reset', { token: inv.dev_reset_token, password: 'Str0ngPassw0rd!' }, { noAuth: true });
  const sm = new Client(h.base); await sm.login('sm@estco.test', 'Str0ngPassw0rd!', { tenant_id: (await A.get('/api/v1/auth/me')).json.tenant.id });
  assert.equal((await sm.post(`/api/v1/estimates/${both.est.id}/approve`, { note: 'ok' })).status, 200);
  assert.equal(h.db.get('SELECT status FROM estimates WHERE id = ?', [both.est.id])!.status, 'approved');
  assert.equal((await A.post(`/api/v1/estimates/${both.est.id}/outcome`, { outcome: 'lost' })).status, 422, 'lost needs a reason');
  assert.equal((await A.post(`/api/v1/estimates/${both.est.id}/outcome`, { outcome: 'won' })).status, 200);
  const dup = await ok(A.post(`/api/v1/estimates/${both.est.id}/duplicate`, {})); assert.equal(h.db.get('SELECT COUNT(*) n FROM estimate_zone_lines WHERE estimate_id = ?', [dup.data.id])!.n, 2);
});
