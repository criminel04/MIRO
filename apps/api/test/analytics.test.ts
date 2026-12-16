import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';
import { resolvePeriod, trendForecast, bucketKeys } from '../src/modules/analytics.ts';

let h: Harness; let A: Client; let B: Client; let job: any; let inv: any; const today = new Date().toISOString().slice(0, 10);
before(async () => {
  h = await startHarness(); A = await registerTenant(h, 'Ana Co', 'a@ana.test'); B = await registerTenant(h, 'Other Co', 'b@other.test'); const S = await seedCommercial(A);
  const { est } = await makeEstimate(A, S, 'E-A1', [{ property: S.p1, distance: 12, zones: [{ zone: S.z1, option: 'Basic' }, { zone: S.z2, option: 'Premium' }] }], { rate_version_id: S.rv.id });
  await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  job = (await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}))).data[0]; await ok(A.post(`/api/v1/jobs/${job.id}/start`), 200); await ok(A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: 20, zone_id: S.z1.id, started_at: today + 'T09:30:00.000Z' }));
  await ok(A.post(`/api/v1/jobs/${job.id}/actuals`, { actual_labor_cost: 150000, actual_materials_cost: 30000, actual_equipment_cost: 10000, actual_travel_cost: 6000 }));
  h.db.run('UPDATE work_order_tasks SET done = 1 WHERE work_order_id IN (SELECT id FROM work_orders WHERE job_id = ?)', [job.id]); await ok(A.post(`/api/v1/jobs/${job.id}/complete`), 200);
  inv = (await ok(A.post('/api/v1/invoices', { number: 'INV-A1', job_id: job.id, lines: [{ description: 'Cleaning', quantity: 1, unit_price: job.price }] }))).data;
  await ok(A.post(`/api/v1/invoices/${inv.id}/send`, { due_date: '2020-01-31' }), 200);
  await ok(A.post('/api/v1/payments', { invoice_id: inv.id, amount: 1000, method: 'bank', is_test: true }));
  await ok(A.post('/api/v1/payments', { invoice_id: inv.id, amount: 2000, method: 'bank' }));
});
after(async () => { await h.close(); });

test('periods: presets, custom ranges, previous period of equal length, granularity, validation', () => {
  const q = (s: string) => new URLSearchParams(s);
  const d7 = resolvePeriod(q('range=7d&asof=2026-03-10')); assert.deepEqual([d7.cur.from, d7.cur.to, d7.cur.days, d7.cur.granularity], ['2026-03-04', '2026-03-10', 7, 'day']); assert.deepEqual(d7.prev, { from: '2026-02-25', to: '2026-03-03' });
  assert.equal(resolvePeriod(q('range=today&asof=2026-03-10')).cur.days, 1); assert.equal(resolvePeriod(q('range=90d&asof=2026-03-10')).cur.granularity, 'week'); assert.equal(resolvePeriod(q('range=12m&asof=2026-03-10')).cur.granularity, 'month');
  const c = resolvePeriod(q('range=custom&from=2026-01-01&to=2026-01-10')); assert.equal(c.cur.days, 10); assert.deepEqual(c.prev, { from: '2025-12-22', to: '2025-12-31' });
  for (const bad of ['range=custom&from=2026-02-01&to=2026-01-01', 'range=custom', 'range=yearly', 'range=7d&asof=garbage']) assert.throws(() => resolvePeriod(q(bad)));
  const keys = bucketKeys('2026-01-05', '2026-03-20', 'month'); assert.deepEqual(keys, ['2026-01', '2026-02', '2026-03']); assert.equal(bucketKeys('2026-03-01', '2026-03-31', 'day').length, 31);
});

test('forecast gate: withheld below 12 months or when the trend is not significant; produced with a band only for a real trend', () => {
  assert.equal(trendForecast([1, 2, 3], 3).ok, false);
  const flatNoise = [100, 120, 90, 110, 95, 125, 105, 98, 118, 92, 108, 101, 115, 97]; const f = trendForecast(flatNoise, 3); assert.equal(f.ok, false); assert.match((f as any).reason, /not statistically distinguishable/);
  const mostlyZero = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 200, 300]; assert.equal(trendForecast(mostlyZero, 3).ok, false);
  const trend = Array.from({ length: 16 }, (_, i) => 1000 + i * 100 + (i % 2 ? 20 : -20)); const g = trendForecast(trend, 3); assert.equal(g.ok, true); if (g.ok) { assert.equal(g.points.length, 3); assert.ok(g.slope > 90 && g.slope < 110); for (const p of g.points) { assert.ok(p.lo <= p.fit && p.fit <= p.hi); } assert.ok(g.r2 > 0.99); }
});

test('FINANCIAL: figures equal the recorded rows; test payments excluded unless asked; aging, waterfall from actuals, forecast withheld with a reason', async () => {
  const r = (await A.get(`/api/v1/analytics/financial?range=30d&asof=${today}`)).json; assert.equal(r.domain, 'financial'); assert.equal(r.period.to, today);
  const k = Object.fromEntries(r.kpis.map((x: any) => [x.key, x])); assert.equal(k.invoiced.value, inv.total); assert.equal(k.invoiced.basis, 'actual'); assert.equal(k.invoiced.sample_size, 1);
  assert.equal(k.received.value, 2000, 'test payment (1000) excluded'); assert.ok(r.warnings.some((w: string) => /test payment/.test(w)));
  const withTest = (await A.get(`/api/v1/analytics/financial?range=30d&asof=${today}&include_test=1`)).json; assert.equal(withTest.kpis.find((x: any) => x.key === 'received').value, 3000);
  assert.equal(k.ar.value, inv.total - 2000); assert.equal(r.ar_aging.find((b: any) => b.label === 'Over 90 days').amount, inv.total - 2000, 'due 2020 -> 90+ days overdue');
  const wf = r.waterfall; assert.equal(wf.basis, 'actual'); assert.equal(wf.sample_size, 1); const get = (l: string) => wf.steps.find((s: any) => s.label === l).value; assert.equal(get('Labour'), -150000); assert.equal(get('Materials'), -30000); assert.equal(get('Job gross profit'), get('Job revenue') - 196000);
  assert.equal(r.forecast.status, 'withheld'); assert.match(r.forecast.reason, /at least 12/);
  const sumTrend = r.trend.reduce((s: number, x: any) => s + x.invoiced, 0); assert.equal(sumTrend, inv.total, 'series sums to the KPI'); assert.equal(r.trend.length, 30);
  const empty = (await A.get(`/api/v1/analytics/financial?range=custom&from=2019-01-01&to=2019-01-31`)).json; assert.equal(empty.kpis.find((x: any) => x.key === 'invoiced').value, 0); assert.equal(empty.waterfall, null);
  const prevCmp = (await A.get(`/api/v1/analytics/financial?range=7d&asof=${new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10)}`)).json; assert.equal(prevCmp.kpis.find((x: any) => x.key === 'invoiced').value, 0, 'invoice is outside a later window');
});

test('SALES, OPERATIONS, ESTIMATING, CUSTOMERS: real rows, sample-size gates, no invented rates', async () => {
  const s = (await A.get('/api/v1/analytics/sales?range=30d')).json; assert.equal(s.kpis.find((x: any) => x.key === 'win_rate').value, null); assert.equal(s.funnel.length, 5); assert.ok(s.funnel_note);
  const o = (await A.get('/api/v1/analytics/operations?range=30d')).json; assert.equal(o.kpis.find((x: any) => x.key === 'jobs_done').value, 1); assert.equal(o.kpis.find((x: any) => x.key === 'on_time').value, null, 'one job is below the sample gate'); assert.equal(o.crew_radar, false);
  assert.equal(o.time_heatmap.values.length, 7); assert.equal(o.time_heatmap.values.flat().reduce((a: number, b: number) => a + b, 0), 20, 'heatmap hours equal the recorded time entry');
  const e = (await A.get('/api/v1/analytics/estimating?range=30d')).json; assert.equal(e.kpis.find((x: any) => x.key === 'estimates').value, 1); assert.equal(e.margin_histogram.reduce((s2: number, b: any) => s2 + b.count, 0), 1); assert.equal(e.margin_scatter.length, 1); assert.equal(e.kpis.find((x: any) => x.key === 'mape').value, null);
  const c = (await A.get('/api/v1/analytics/customers?range=30d')).json; assert.equal(c.top_customers.length, 1); assert.equal(c.top_customers[0].revenue, inv.total); assert.equal(c.kpis.find((x: any) => x.key === 'retention').value, null); assert.equal(c.kpis.find((x: any) => x.key === 'ltv').value, null, 'one paying customer < 3');
});

test('analytics are tenant-isolated and permission-gated', async () => {
  const f = (await B.get(`/api/v1/analytics/financial?range=12m`)).json; assert.equal(f.kpis.find((x: any) => x.key === 'invoiced').value, 0); assert.equal(f.waterfall, null);
  assert.equal((await B.get('/api/v1/analytics/customers?range=12m')).json.top_customers.length, 0);
  assert.equal((await new Client(h.base).get('/api/v1/analytics/financial')).status, 401);
  assert.equal((await A.get('/api/v1/analytics/financial?range=bogus')).status, 422);
  const d = (await A.get('/api/v1/analytics/datasets')).json; assert.equal(d.datasets.length, 5); assert.ok(d.datasets.every((x: any) => x.available));
});
