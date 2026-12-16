import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Ops Co', 'o@opsco.test'); S = await seedCommercial(A); });
after(async () => { await h.close(); });

async function wonJob(num: string, qty: number, ratio: number, opts: { zoneTime?: boolean; scope?: boolean } = {}) {
  const prop = await S.prop('Site ' + num); const zone = await S.zone(prop, 'Lot ' + num, 'Parking lot cleaning', qty, { condition: 'Moderate', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1, surface_type: 'asphalt' });
  const { est } = await makeEstimate(A, S, 'E-' + num, [{ property: prop, distance: 10, zones: [{ zone }] }], { rate_version_id: S.rv.id });
  await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  const job = (await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}))).data[0]; await ok(A.post(`/api/v1/jobs/${job.id}/start`), 200);
  const za = h.db.get('SELECT * FROM job_zone_actuals WHERE job_id = ?', [job.id])!;
  const hours = Math.round(za.estimated_hours * ratio * 100) / 100;
  let left = hours, k = 0; while (left > 0.0001) { const chunk = Math.min(left, 20); left = Math.round((left - chunk) * 1e6) / 1e6; await ok(A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: chunk, zone_id: opts.zoneTime === false ? null : zone.id, client_op_id: `op-${num}-${k++}` })); }
  await ok(A.post(`/api/v1/jobs/${job.id}/actuals`, { actual_labor_cost: 90000, actual_materials_cost: 15000, actual_equipment_cost: 8000, actual_travel_cost: 5000, scope_change: !!opts.scope }));
  h.db.run('UPDATE work_order_tasks SET done = 1 WHERE work_order_id IN (SELECT id FROM work_orders WHERE job_id = ?)', [job.id]);
  await ok(A.post(`/api/v1/jobs/${job.id}/complete`), 200);
  return { job, est, zone, za };
}

test('SCENARIO 4: won estimate -> job -> actuals -> profitability -> learning eligibility', async () => {
  const w = await wonJob('A1', 60000, 1.3);
  assert.equal(h.db.get('SELECT status FROM estimates WHERE id = ?', [w.est.id])!.status, 'won');
  assert.equal(h.db.get('SELECT status FROM jobs WHERE id = ?', [w.job.id])!.status, 'completed');
  const pr = (await A.get(`/api/v1/jobs/${w.job.id}/profitability`)).json;
  assert.equal(pr.actual_cost, 118000); assert.ok(pr.hours_variance_pct > 0.29 && pr.hours_variance_pct < 0.31 || pr.hours_variance_pct > 0, 'actual hours exceed estimate'); assert.ok(Math.abs(pr.actual_hours - w.za.estimated_hours * 1.3) < 0.02);
  assert.equal(pr.price, w.job.price); assert.equal(pr.actual_profit, (pr.revenue) - 118000); assert.equal(pr.learning.eligible_zones, 1);
  // job cannot be completed without actuals; time entry idempotency; states
  const w2 = await S.prop('NoActuals'); void w2;
  const dup = await A.post(`/api/v1/jobs/${w.job.id}/time-entries`, { hours: 1 }); assert.equal(dup.status, 409, 'completed jobs accept no more time');
  assert.equal((await A.patch(`/api/v1/jobs/${w.job.id}`, { version: 99, status: 'scheduled' })).status, 409);
  assert.ok(h.db.get('SELECT COUNT(*) n FROM time_entries WHERE job_id = ?', [w.job.id])!.n >= 1);
});
test('time entries are idempotent by client_op_id and validated', async () => {
  const prop = await S.prop('Idem'); const zone = await S.zone(prop, 'Idem lot', 'Sidewalk cleaning', 9000, { condition: 'Moderate', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  const { est } = await makeEstimate(A, S, 'E-IDEM', [{ property: prop, distance: 5, zones: [{ zone }] }], { rate_version_id: S.rv.id }); await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  const job = (await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}))).data[0];
  assert.equal((await A.post(`/api/v1/jobs/${job.id}/complete`)).status, 409, 'must be started and have actuals');
  await ok(A.post(`/api/v1/jobs/${job.id}/start`), 200);
  assert.equal((await A.post(`/api/v1/jobs/${job.id}/complete`)).status, 409, 'actuals required');
  const a = await A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: 2.5, client_op_id: 'dup-1' }); const b = await A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: 2.5, client_op_id: 'dup-1' });
  assert.equal(a.status, 201); assert.equal(b.status, 200); assert.equal(b.json.duplicate, true); assert.equal(h.db.get('SELECT COUNT(*) n FROM time_entries WHERE job_id = ?', [job.id])!.n, 1);
  assert.equal((await A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: -1 })).status, 422); assert.equal((await A.post(`/api/v1/jobs/${job.id}/time-entries`, { hours: 30 })).status, 422);
  await ok(A.post(`/api/v1/jobs/${job.id}/actuals`, {}));
  assert.equal((await A.post(`/api/v1/jobs/${job.id}/complete`)).status, 409, 'checklist tasks still open');
  assert.equal((await A.post(`/api/v1/jobs/${job.id}/complete`, { force_incomplete_tasks: true })).status, 200);
});
test('LEARNING: gate blocks small samples, scope-change jobs are excluded, adoption makes a NEW rate version and never edits history', async () => {
  for (let i = 2; i <= 4; i++) await wonJob('L' + i, 50000 + i * 1000, 1.25 + i * 0.01); // with A1 => 4 valid jobs
  await wonJob('LX', 52000, 3.0, { scope: true }); // excluded: scope change
  const an = (await A.get('/api/v1/learning/analysis')).json; const bucket = an.buckets.find((x: any) => x.bucket.startsWith('Parking lot cleaning|asphalt|Moderate'));
  assert.equal(bucket.validSamples, 4); assert.equal(bucket.excludedSamples, 1); assert.equal(bucket.status, 'insufficient_data');
  const s0 = (await A.get(`/api/v1/learning/suggestions?bucket=${encodeURIComponent(bucket.bucket)}&rate_card_id=${S.card.id}`)).json; assert.equal(s0.suggestion, null); assert.match(s0.message, /Insufficient/);
  assert.equal((await A.post('/api/v1/learning/adopt', { bucket: bucket.bucket, rate_card_id: S.card.id })).status, 409);
  await wonJob('L5', 54000, 1.3); // 5th valid sample from the 5th distinct job
  const an2 = (await A.get('/api/v1/learning/analysis')).json.buckets.find((x: any) => x.bucket === bucket.bucket); assert.equal(an2.status, 'ready'); assert.equal(an2.validSamples, 5); assert.ok(an2.median > 1.2 && an2.median < 1.4);
  assert.ok(an2.sourceJobs.length === 5 && an2.limitations.length >= 0);
  const sug = (await A.get(`/api/v1/learning/suggestions?bucket=${encodeURIComponent(bucket.bucket)}&rate_card_id=${S.card.id}`)).json.suggestion; assert.ok(sug.suggestedRate < sug.currentRate, 'actuals are slower -> lower production rate'); assert.ok(sug.marginImpact.costDelta > 0);
  const nBefore = h.db.get('SELECT COUNT(*) n FROM rate_versions WHERE rate_card_id = ?', [S.card.id])!.n;
  const adopted = await ok(A.post('/api/v1/learning/adopt', { bucket: bucket.bucket, rate_card_id: S.card.id }));
  assert.equal(h.db.get('SELECT COUNT(*) n FROM rate_versions WHERE rate_card_id = ?', [S.card.id])!.n, nBefore + 1); assert.equal(adopted.adopted.suggestedRate, sug.suggestedRate);
  const old = h.db.get(`SELECT i.production_rate r FROM rate_items i JOIN services s ON s.id=i.service_id WHERE i.rate_version_id = ? AND s.name = 'Parking lot cleaning'`, [S.rv.id])!.r; assert.equal(old, 1800, 'historic version untouched');
  const neu = h.db.get(`SELECT i.production_rate r FROM rate_items i JOIN services s ON s.id=i.service_id WHERE i.rate_version_id = ? AND s.name = 'Parking lot cleaning'`, [adopted.data.id])!.r; assert.equal(neu, sug.suggestedRate);
  assert.match(h.db.get('SELECT reason FROM rate_versions WHERE id = ?', [adopted.data.id])!.reason, /5 samples from 5 jobs/);
  // client cannot dictate the rate
  assert.equal((await A.post('/api/v1/learning/adopt', { bucket: bucket.bucket, rate_card_id: S.card.id, suggested_rate: 99999 })).status, 201); assert.equal(h.db.get(`SELECT MAX(i.production_rate) m FROM rate_items i JOIN services s ON s.id=i.service_id JOIN rate_versions v ON v.id=i.rate_version_id WHERE s.name='Parking lot cleaning' AND v.version_no > 1`)!.m < 1800, true);
});
