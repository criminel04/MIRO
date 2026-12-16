import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';
import { scoreLead } from '../src/modules/crm.ts';

let h: Harness; let A: Client; let B: Client;
before(async () => { h = await startHarness(); A = await registerTenant(h, 'Crm Co', 'c@crm.test'); B = await registerTenant(h, 'Other Co', 'o@other.test'); });
after(async () => { await h.close(); });

test('lead scoring is a documented checklist, convert creates customer once', async () => {
  assert.deepEqual(scoreLead({ email: 'a@b.c', phone: '1', property_count: 4, estimated_value: 600000, source: 'Referral', status: 'qualified' }).score, 90);
  assert.equal(scoreLead({}).score, 0);
  const lead = (await ok(A.post('/api/v1/leads', { name: 'Pat', company: 'Acme Plaza LLC', email: 'p@acme.test', property_count: 2 }))).data;
  assert.equal((await A.patch(`/api/v1/leads/${lead.id}`, { score: 99, version: lead.version })).status, 422);
  const sc = (await ok(A.post(`/api/v1/leads/${lead.id}/score`), 200)); assert.equal(sc.score, 20); assert.match(sc.reasons[0], /^\+/);
  const conv = await ok(A.post(`/api/v1/leads/${lead.id}/convert`)); assert.equal(conv.customer.name, 'Acme Plaza LLC');
  assert.equal((await A.post(`/api/v1/leads/${lead.id}/convert`)).status, 409);
  assert.equal(h.db.all('SELECT * FROM contacts WHERE customer_id = ?', [conv.customer.id]).length, 1);
});
test('duplicates, import (dry run, errors, formula-safe) and export', async () => {
  await ok(A.post('/api/v1/customers', { name: 'Acme Plaza Inc.' }));
  const d = (await A.get('/api/v1/customers/duplicates')).json; assert.ok(d.data.some((x: any) => /suffix/.test(x.reason)));
  const csv = 'name,type,segment\nNorthgate Mall,company,retail\n=cmd|x,company,\n,company,\nBad Type,spaceship,\nAcme Plaza LLC,company,\n';
  const dry = (await ok(A.post('/api/v1/customers/import', { csv }), 200)); assert.equal(dry.dry_run, true); assert.equal(dry.imported, 0); assert.equal(dry.errors.length, 3);
  assert.equal((await A.post('/api/v1/customers/import', { csv, dry_run: false })).status, 422);
  const real = await ok(A.post('/api/v1/customers/import', { csv, dry_run: false, skip_errors: true }), 200); assert.equal(real.imported, 2);
  const ex = await A.get('/api/v1/customers/export'); assert.equal(ex.status, 200); const text = ex.buf!.toString('utf8'); assert.ok(text.includes('Northgate Mall')); assert.ok(!/^=/m.test(text));
  assert.equal(((await B.get('/api/v1/customers')).json.data).length, 0);
});
test('opportunity close rules, win/loss analytics with sample-size gate', async () => {
  const c = (await ok(A.post('/api/v1/customers', { name: 'Zed Corp' }))).data;
  const o = (await ok(A.post('/api/v1/opportunities', { customer_id: c.id, name: 'Zed deal', value: 100000 }))).data;
  assert.equal((await A.patch(`/api/v1/opportunities/${o.id}`, { status: 'won', version: o.version })).status, 422);
  assert.equal((await A.post(`/api/v1/opportunities/${o.id}/close`, { outcome: 'lost' })).status, 422);
  await ok(A.post(`/api/v1/opportunities/${o.id}/close`, { outcome: 'lost', lost_reason: 'price', lost_to_price: true }), 200);
  assert.equal((await A.post(`/api/v1/opportunities/${o.id}/close`, { outcome: 'won' })).status, 409);
  const wl = (await A.get('/api/v1/analytics/winloss')).json; assert.equal(wl.opportunities.lost, 1); assert.equal(wl.opportunities.lost_on_price, 1);
  const f = (await A.get('/api/v1/analytics/forecast')).json; assert.equal(f.historical_win_rate, null); assert.match(f.assumptions.join(' '), /withheld/); assert.equal(f.sample_size, 1);
  assert.equal((await B.get('/api/v1/analytics/winloss')).json.opportunities.closed, 0);
});
test('timeline, customer value and dashboard come from records; dispatch conflicts and honest routing', async () => {
  const S = await seedCommercial(A, ' x'); const { est } = await makeEstimate(A, S, 'E-C1', [{ property: S.p1, distance: 10, zones: [{ zone: S.z1 }] }], { rate_version_id: S.rv.id });
  await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  const job = (await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}))).data[0];
  const tl = (await A.get(`/api/v1/customers/${S.customer.id}/timeline`)).json.data; assert.ok(tl.some((x: any) => x.type === 'job') && tl.some((x: any) => x.type === 'estimate'));
  const v = (await A.get(`/api/v1/customers/${S.customer.id}/value`)).json; assert.equal(v.invoiced, 0); assert.match(v.basis, /not a lifetime-value prediction/);
  const d = (await A.get('/api/v1/analytics/dashboard')).json; assert.match(d.basis, /nothing here is a prediction/); assert.equal(d.pipeline.open, 0);
  const crew = (await ok(A.post('/api/v1/crews', { name: 'Crew A', size: 3, capacity_hours_per_day: 8 }))).data;
  const as1 = await A.post(`/api/v1/jobs/${job.id}/assign`, { crew_id: crew.id, scheduled_start: '2026-06-01T08:00:00Z', scheduled_end: '2026-06-01T12:00:00Z' }); assert.equal(as1.status, 200);
  const other = (await ok(A.post('/api/v1/jobs', { number: 'J-OVL', customer_id: S.customer.id, estimated_hours: 6 }))).data;
  const clash = await A.post(`/api/v1/jobs/${other.id}/assign`, { crew_id: crew.id, scheduled_start: '2026-06-01T10:00:00Z', scheduled_end: '2026-06-01T14:00:00Z' }); assert.equal(clash.status, 409);
  assert.equal((await A.post(`/api/v1/jobs/${other.id}/assign`, { crew_id: crew.id, scheduled_start: '2026-06-01T10:00:00Z', scheduled_end: '2026-06-01T14:00:00Z', force: true })).status, 200);
  const cf = (await A.get('/api/v1/dispatch/conflicts?date=2026-06-01')).json; assert.ok(cf.conflicts.some((x: any) => x.kind === 'overlap'));
  const rt = (await A.get(`/api/v1/dispatch/route?date=2026-06-01&crew_id=${crew.id}`)).json; assert.match(rt.notice, /NOT a drive route/); assert.ok(rt.jobs_without_coordinates.length >= 1);
  assert.equal((await B.post(`/api/v1/jobs/${job.id}/assign`, { crew_id: crew.id, scheduled_start: 'a', scheduled_end: 'b' })).status, 404);
});
