import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, registerTenant, startHarness, PW } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';
import { tenantTables } from '../src/modules/dataops.ts';

let h: Harness; let A: Client; let B: Client; let S: Awaited<ReturnType<typeof seedCommercial>>; let tenantA: string; let tenantB: string;
before(async () => {
  process.env.SITEBID_DATA_DIR = mkdtempSync(join(tmpdir(), 'sbops-')); h = await startHarness(); A = await registerTenant(h, 'Export Co', 'e@export.test'); B = await registerTenant(h, 'Bystander Co', 'b@by.test'); S = await seedCommercial(A);
  tenantA = (await A.get('/api/v1/auth/me')).json.tenant.id; tenantB = (await B.get('/api/v1/auth/me')).json.tenant.id; await seedCommercial(B);
  const { est } = await makeEstimate(A, S, 'E-X1', [{ property: S.p1, distance: 10, zones: [{ zone: S.z1 }, { zone: S.z2 }] }], { rate_version_id: S.rv.id }); await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  await ok(A.post(`/api/v1/estimates/${est.id}/proposals`, { number: 'P-X1' })); await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'); await A.call('POST', '/api/v1/files', undefined, { rawBody: png, headers: { 'Content-Type': 'image/png', 'X-File-Name': 'site.png' } });
});
after(async () => { await h.close(); });

test('SCENARIO 10: export a tenant, verify, restore into a new workspace, counts and relationships match; other tenants untouched', async () => {
  const exp = await A.get('/api/v1/admin/export'); assert.equal(exp.status, 200); const bundle = JSON.parse(exp.buf!.toString());
  const text = exp.buf!.toString(); assert.ok(!/password_hash|token_hash|key_hash|secret_enc|mfa_secret/.test(text), 'no credential columns in export');
  assert.ok(!text.includes(tenantB), 'no other tenant id appears');
  assert.ok(bundle.counts.estimates >= 1 && bundle.counts.documents === 1 && bundle.files.length === 1);
  const v = await A.call('POST', '/api/v1/admin/restore/verify', undefined, { rawBody: exp.buf!, headers: { 'Content-Type': 'application/json' } }); assert.equal(v.json.ok, true, JSON.stringify(v.json.problems));
  // tampering is detected
  const bad = JSON.parse(text); bad.tables.customers[0].name = 'Tampered'; const vb = await A.call('POST', '/api/v1/admin/restore/verify', undefined, { rawBody: Buffer.from(JSON.stringify(bad)), headers: { 'Content-Type': 'application/json' } }); assert.equal(vb.json.ok, false); assert.match(JSON.stringify(vb.json.problems), /Checksum/);
  const before = Object.fromEntries(tenantTables(h.app).map((t) => [t, h.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [tenantB])!.n]));
  const r = await A.call('POST', '/api/v1/admin/restore?name=Restored%20Test', undefined, { rawBody: exp.buf!, headers: { 'Content-Type': 'application/json' } }); assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.counts_match, true); assert.equal(r.json.relationship_violations, 0); const nt = r.json.tenant_id; assert.notEqual(nt, tenantA);
  for (const t of tenantTables(h.app)) assert.equal(h.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [nt])!.n, h.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [tenantA])!.n, t);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM estimate_versions WHERE tenant_id = ? AND id IN (SELECT id FROM estimate_versions WHERE tenant_id = ?)', [nt, tenantA])!.n, 0, 'ids regenerated');
  for (const t of tenantTables(h.app)) assert.equal(h.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [tenantB])!.n, before[t], 'bystander untouched');
  // restored workspace is usable and its historical calculations still verify
  const sw = await A.post('/api/v1/auth/switch-tenant', { tenant_id: nt }); assert.equal(sw.status, 200); A.token = sw.json.token ?? A.token;
  const ests = (await A.get('/api/v1/estimates')).json.data; assert.equal(ests.length, 1); const ver = await A.get(`/api/v1/estimates/${ests[0].id}/versions/1/verify`); assert.equal(ver.status, 200); assert.equal(ver.json.reproducible, true); assert.equal(ver.json.hash_matches, true);
  const doc = (await A.get('/api/v1/documents')).json.data[0]; assert.equal((await A.get(`/api/v1/files/${doc.id}`)).status, 200, 'restored file readable');
  assert.equal((await A.get('/api/v1/admin/audit/verify')).json.ok, true);
});
test('data deletion: owner closes workspace, platform purge removes every row of that tenant only', async () => {
  const C = await registerTenant(h, 'Doomed Co', 'd@doomed.test'); const tid = (await C.get('/api/v1/auth/me')).json.tenant.id; await seedCommercial(C);
  assert.equal((await C.post('/api/v1/admin/deletion-request', { confirm: 'wrong', export_acknowledged: true })).status, 422);
  const slug = (await C.get('/api/v1/auth/me')).json.tenant.slug; assert.equal((await C.post('/api/v1/admin/deletion-request', { confirm: slug })).status, 422);
  assert.equal((await C.post('/api/v1/admin/deletion-request', { confirm: slug, export_acknowledged: true })).status, 200);
  assert.equal((await C.get('/api/v1/customers')).status === 200 && (await C.get('/api/v1/customers')).json.data.length > 0, false, 'closed workspace is inaccessible');
  const before = h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ?', [tenantB])!.n;
  const res = purge(tid); assert.equal(res.remaining, 0); assert.equal(h.db.get('SELECT COUNT(*) n FROM customers WHERE tenant_id = ?', [tenantB])!.n, before);
  assert.equal(h.db.get('SELECT name FROM tenants WHERE id = ?', [tid])!.name, 'Deleted workspace');
  // normal users cannot call platform routes
  assert.equal((await A.post(`/api/v1/platform/tenants/${tid}/purge`, { confirm: slug })).status, 403);
});
import { purgeTenant } from '../src/modules/dataops.ts';
const purge = (id: string) => purgeTenant(h.app, id, null);
