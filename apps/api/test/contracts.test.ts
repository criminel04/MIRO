import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>; let contract: any; let estA: any, estB: any, estAdata: any, estBdata: any;
before(async () => {
  h = await startHarness(); A = await registerTenant(h, 'Contract Co', 'c@contractco.test'); S = await seedCommercial(A);
  const p2 = await S.prop('Harbor View North'); const z3 = await S.zone(p2, 'North lot', 'Parking lot cleaning', 30000, { condition: 'Heavy', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  const p3 = await S.prop('Harbor View South'); const z4 = await S.zone(p3, 'South walks', 'Sidewalk cleaning', 12000, { condition: 'Light', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  // one estimate with 2 properties + one separate estimate for the 3rd property
  const a = await makeEstimate(A, S, 'E-C1', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1 }, { zone: S.z2 }] }, { property: p2, distance: 18, zones: [{ zone: z3 }] }], { rate_version_id: S.rv.id });
  const b = await makeEstimate(A, S, 'E-C2', [{ property: p3, distance: 25, zones: [{ zone: z4 }] }], { rate_version_id: S.rv.id });
  estA = a.est; estB = b.est;
  estAdata = await ok(A.post(`/api/v1/estimates/${estA.id}/calculate`)); estBdata = await ok(A.post(`/api/v1/estimates/${estB.id}/calculate`));
  await ok(A.post(`/api/v1/estimates/${estA.id}/auto-approve`), 200); await ok(A.post(`/api/v1/estimates/${estB.id}/auto-approve`), 200);
});
after(async () => { await h.close(); });

test('SCENARIO 2: multi-property contract — prices conserve, shared costs allocate exactly under every rule', async () => {
  const r = await ok(A.post('/api/v1/contracts/from-estimates', { number: 'K-100', customer_id: S.customer.id, estimate_ids: [estA.id, estB.id], start_date: '2027-01-01', term_months: 36, visits_per_year: 12, price_escalator_ppm: 30000, shared_pools: [{ label: 'Shared mobilization', amount: 123457 }, { label: 'Regional supervision', amount: 98765 }], cost_growth_ppm: { labor: 45000, materials: 30000, fuel: 60000 } }));
  contract = r.data; const expectPrice = (estAdata.result.scenarios.target.finalBid + estBdata.result.scenarios.target.finalBid) * 12;
  assert.equal(contract.annual_value, expectPrice);
  const props = h.db.all('SELECT * FROM contract_properties WHERE contract_id = ?', [contract.id]); assert.equal(props.length, 3);
  assert.equal(props.reduce((s: number, x: any) => s + x.annual_price, 0), expectPrice, 'property prices sum exactly to the contract price');
  for (const rule of ['crew_hours', 'area', 'direct_cost', 'equal']) {
    const pr = (await A.get(`/api/v1/contracts/${contract.id}/profitability?rule=${rule}`)).json;
    assert.equal(pr.aggregate.totalShared, 123457 + 98765, rule); assert.equal(pr.shares.reduce((s: number, x: any) => s + x.allocatedTotal, 0), 123457 + 98765, `${rule}: allocation conserves`);
    assert.equal(pr.aggregate.totalPrice, expectPrice); assert.equal(pr.aggregate.profit, pr.aggregate.totalPrice - pr.aggregate.totalCost);
  }
  assert.equal((await A.get(`/api/v1/contracts/${contract.id}/profitability?rule=bogus`)).status, 422);
  assert.equal((await A.patch(`/api/v1/contracts/${contract.id}`, { version: 1, annual_value: 1 })).status, 403);
  assert.equal((await A.post('/api/v1/contracts/from-estimates', { number: 'K-X', customer_id: S.customer.id, estimate_ids: [estA.id], start_date: '2027-01-01', term_months: 0 })).status, 422);
});

test('SCENARIO 3: multi-year — year-by-year margin, erosion detected, break-even escalator really breaks even', async () => {
  const pr = (await A.get(`/api/v1/contracts/${contract.id}/projection?years=3`)).json; const rows = pr.projection.rows;
  assert.equal(rows.length, 3); assert.equal(rows[0].price, contract.annual_value);
  assert.ok(Math.abs(rows[1].price - Math.round(rows[0].price * 1.03)) <= 1, 'year-2 price = year-1 x (1 + 3.0%)');
  assert.ok(rows[1].cost > rows[0].cost, 'costs grow under the entered growth assumptions');
  const base0 = (await A.get(`/api/v1/contracts/${contract.id}/projection?years=3&escalator_ppm=0`)).json;
  const cur = h.db.get('SELECT version v FROM contracts WHERE id = ?', [contract.id])!.v; assert.equal((await A.patch(`/api/v1/contracts/${contract.id}`, { version: cur, floor_margin_ppm: base0.projection.rows[0].marginPpm - 3000 })).status, 200);
  const flat = (await A.get(`/api/v1/contracts/${contract.id}/projection?years=3&escalator_ppm=0`)).json; assert.equal(flat.projection.erosionDetected, true); assert.ok(flat.warnings.length === 1);
  assert.ok(flat.projection.rows[2].marginPpm < flat.projection.rows[0].marginPpm);
  const be = flat.break_even_escalator; assert.ok(be.escalatorPpm !== null && be.escalatorPpm > 0);
  const at = (await A.get(`/api/v1/contracts/${contract.id}/projection?years=3&escalator_ppm=${be.escalatorPpm}`)).json; assert.ok(at.projection.yearsBelowFloor.length === 0, 'at the break-even escalator no year is below the floor margin');
  const below = (await A.get(`/api/v1/contracts/${contract.id}/projection?years=3&escalator_ppm=${Math.max(0, be.escalatorPpm - 2000)}`)).json; assert.ok(below.projection.yearsBelowFloor.length > 0, 'slightly below the break-even escalator, some year breaches the floor');
  assert.equal((await A.get(`/api/v1/contracts/${contract.id}/projection?years=99`)).status, 422);
  assert.match(pr.assumptions.cost_growth_source, /user-entered/);
});

test('lifecycle, change orders, renewals, visits, comparison, recommendations', async () => {
  assert.equal((await A.post(`/api/v1/contracts/${contract.id}/activate`)).status, 200); assert.equal((await A.post(`/api/v1/contracts/${contract.id}/activate`)).status, 409);
  const before = h.db.get('SELECT annual_value FROM contracts WHERE id = ?', [contract.id])!.annual_value;
  const co = (await ok(A.post('/api/v1/change-orders', { contract_id: contract.id, number: 'CO-1', description: 'Add loading dock', price_delta: 120000, cost_delta: 70000 }))).data;
  assert.equal((await A.post(`/api/v1/change-orders/${co.id}/approve`)).status, 409, 'must be submitted first');
  assert.equal((await A.patch(`/api/v1/change-orders/${co.id}`, { version: 1, status: 'approved' })).status, 403);
  await ok(A.post(`/api/v1/change-orders/${co.id}/submit`), 200); await ok(A.post(`/api/v1/change-orders/${co.id}/approve`), 200);
  assert.equal(h.db.get('SELECT annual_value FROM contracts WHERE id = ?', [contract.id])!.annual_value, before + 120000);
  assert.equal(h.db.get('SELECT current_scope_version v FROM contracts WHERE id = ?', [contract.id])!.v, 2); assert.equal(h.db.get('SELECT COUNT(*) n FROM contract_amendments WHERE contract_id = ?', [contract.id])!.n, 1);
  const v = await ok(A.post(`/api/v1/contracts/${contract.id}/generate-visits`, { frequency: 'monthly', count: 12, visits_per_year: 12 })); assert.equal(v.created, 12);
  const ren = (await A.get('/api/v1/contracts/renewals?days=2000')).json.data; assert.ok(ren.some((x: any) => x.number === 'K-100' && x.notice_deadline < x.end_date));
  const rec = (await ok(A.post(`/api/v1/contracts/${contract.id}/renewal-recommendation`), 200)); assert.equal(rec.advisoryOnly, true); assert.ok(rec.recommendations.some((x: any) => x.action === 'collect_more_data'));
  const cmp = (await A.get(`/api/v1/contracts/compare?ids=${contract.id},${contract.id}`)).json.data; assert.equal(cmp.length, 2);
  assert.equal((await A.post(`/api/v1/contracts/${contract.id}/terminate`, { reason: 'test' })).status, 200);
});
