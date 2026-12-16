import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client, PW, registerTenant, startHarness } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { makeEstimate, ok, seedCommercial } from './fixtures.ts';

let h: Harness; let A: Client; let S: Awaited<ReturnType<typeof seedCommercial>>; let tenantId: string; let job: any; let tasks: any[];
before(async () => {
  process.env.SITEBID_DATA_DIR = mkdtempSync(join(tmpdir(), 'sbdata-')); h = await startHarness(); A = await registerTenant(h, 'Data Co', 'd@dataco.test'); S = await seedCommercial(A); tenantId = (await A.get('/api/v1/auth/me')).json.tenant.id;
  const { est } = await makeEstimate(A, S, 'E-S1', [{ property: S.p1, distance: 10, zones: [{ zone: S.z1 }, { zone: S.z2 }] }], { rate_version_id: S.rv.id }); await ok(A.post(`/api/v1/estimates/${est.id}/calculate`)); await ok(A.post(`/api/v1/estimates/${est.id}/auto-approve`), 200);
  job = (await ok(A.post(`/api/v1/estimates/${est.id}/create-job`, {}))).data[0]; tasks = h.db.all('SELECT * FROM work_order_tasks ORDER BY position');
});
after(async () => { await h.close(); });
const op = (o: any) => ({ op_id: randomUUID(), ...o });

test('SCENARIO 7: offline queue replays idempotently; stale edits become VISIBLE conflicts; resolution is explicit', async () => {
  const pull = (await A.get('/api/v1/sync/pull')).json; assert.equal(pull.jobs.length, 1); assert.equal(pull.tasks.length, 2);
  const t0 = pull.tasks[0]; const te = randomUUID(); const sig = randomUUID();
  // device 1 (offline): create a time entry, tick a task done, sign off
  const batch = { device_id: 'phone-1', operations: [
    op({ entity: 'time-entries', entity_id: te, action: 'create', payload: { job_id: job.id, hours: 3.5, client_op_id: 'dev1-1' } }),
    op({ entity: 'work-order-tasks', entity_id: t0.id, action: 'update', payload: { done: true }, base_version: t0.version }),
    op({ entity: 'customer-signoffs', entity_id: sig, action: 'create', payload: { job_id: job.id, signer_name: 'Pat Manager', signed_at: new Date().toISOString() } }),
  ] };
  // meanwhile an office user edits the same task online
  await A.patch(`/api/v1/work-order-tasks/${t0.id}`, { version: t0.version, description: 'Edited in the office while the crew was offline' });
  const r = (await A.post('/api/v1/sync/push', batch)).json; assert.equal(r.results[0].status, 'applied'); assert.equal(r.results[1].status, 'conflict', 'stale base_version is never silently overwritten'); assert.equal(r.results[2].status, 'applied');
  assert.equal(h.db.get('SELECT done, description FROM work_order_tasks WHERE id = ?', [t0.id])!.done, 0); assert.match(h.db.get('SELECT description FROM work_order_tasks WHERE id = ?', [t0.id])!.description, /Edited in the office/);
  // replay the whole batch (network retry): no duplicates, conflict reported again but not re-applied
  const r2 = (await A.post('/api/v1/sync/push', batch)).json; assert.ok(r2.results.every((x: any) => x.duplicate)); assert.equal(h.db.get('SELECT COUNT(*) n FROM time_entries WHERE job_id = ?', [job.id])!.n, 1); assert.equal(h.db.get('SELECT COUNT(*) n FROM customer_signoffs')!.n, 1);
  const conf = (await A.get('/api/v1/sync/conflicts')).json.data; assert.equal(conf.length, 1); assert.equal(conf[0].conflict_detail.server.description.startsWith('Edited'), true); assert.deepEqual(conf[0].payload, { done: true });
  assert.equal((await A.post(`/api/v1/sync/conflicts/${conf[0].id}/resolve`, { resolution: 'bogus' })).status, 422);
  assert.equal((await A.post(`/api/v1/sync/conflicts/${conf[0].id}/resolve`, { resolution: 'keep_client' })).status, 200); assert.equal(h.db.get('SELECT done FROM work_order_tasks WHERE id = ?', [t0.id])!.done, 1); assert.match(h.db.get('SELECT description FROM work_order_tasks WHERE id = ?', [t0.id])!.description, /Edited in the office/, 'only the conflicting field is applied');
  assert.equal((await A.get('/api/v1/sync/conflicts')).json.data.length, 0); assert.equal((await A.post(`/api/v1/sync/conflicts/${conf[0].id}/resolve`, { resolution: 'keep_server' })).status, 404);
  // rejected operations are reported, not hidden
  const bad = (await A.post('/api/v1/sync/push', { device_id: 'phone-1', operations: [op({ entity: 'invoices', entity_id: randomUUID(), action: 'create', payload: {} }), op({ entity: 'time-entries', entity_id: randomUUID(), action: 'create', payload: { job_id: randomUUID(), hours: 1 } }), { op_id: 'x', entity: 'time-entries', entity_id: 'nope' }] })).json;
  assert.deepEqual(bad.results.map((x: any) => x.status), ['rejected', 'rejected', 'rejected']);
  // permission is enforced per operation: auditor (read-only) cannot push writes
  const roles = (await A.get('/api/v1/admin/roles')).json.data; const inv = await ok(A.post('/api/v1/admin/users/invite', { email: 'sy@dataco.test', name: 'Aud', role_id: roles.find((x: any) => x.key === 'auditor').id })); await A.call('POST', '/api/v1/auth/password/reset', { token: inv.dev_reset_token, password: PW }, { noAuth: true });
  const aud = new Client(h.base); await aud.login('sy@dataco.test', PW, { tenant_id: tenantId }); assert.equal((await aud.post('/api/v1/sync/push', { device_id: 'x', operations: [] })).status, 403);
  // client op ids from tenant B cannot collide with / reveal tenant A's
  const B = await registerTenant(h, 'Other Data Co', 'b@otherdata.test'); assert.equal((await B.get('/api/v1/sync/conflicts')).json.data.length, 0); assert.equal((await B.get('/api/v1/sync/pull')).json.jobs.length, 0);
});

test('files: type allow-list, content sniffing, size, name sanitising, classification, access log, no path traversal', async () => {
  const up = (body: Buffer | string, type: string, name = 'x.pdf', hdr: Record<string, string> = {}) => fetch(h.base + '/api/v1/files', { method: 'POST', headers: { 'content-type': type, authorization: `Bearer ${A.token}`, 'x-file-name': encodeURIComponent(name), ...hdr }, body: body as any });
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF'); const r = await up(pdf, 'application/pdf', '../../etc/passwd.pdf', { 'x-classification': 'confidential' }); assert.equal(r.status, 201); const j: any = await r.json(); assert.ok(!j.data.name.includes('/') && !j.data.name.includes('..'), j.data.name); assert.match(j.scan, /unscanned/);
  assert.equal((await up(Buffer.from('MZ\x90\x00'), 'application/x-msdownload', 'a.exe')).status, 415); assert.equal((await up(Buffer.from('<?php echo 1;'), 'application/pdf', 'a.pdf')).status, 415, 'content must match the declared type'); assert.equal((await up(Buffer.alloc(0), 'application/pdf')).status, 400 + 22);
  const dl = await A.get(`/api/v1/files/${j.data.id}`); assert.equal(dl.status, 200); assert.equal(dl.headers.get('x-content-type-options'), 'nosniff'); assert.match(dl.headers.get('content-disposition')!, /^attachment/); assert.equal(h.db.get(`SELECT COUNT(*) n FROM document_access_log WHERE document_id = ? AND action = 'download'`, [j.data.id])!.n, 1);
  assert.equal(readFileSync(join(process.env.SITEBID_DATA_DIR!, 'files', h.db.get('SELECT storage_key k FROM documents WHERE id = ?', [j.data.id])!.k)).equals(pdf), true);
  assert.equal((await A.patch(`/api/v1/documents/${j.data.id}`, { version: 1, sha256: 'x' })).status, 403); assert.equal((await A.post('/api/v1/documents', { name: 'direct' })).status, 403);
  const B = await registerTenant(h, 'Third Co', 'c@third.test'); assert.equal((await B.get(`/api/v1/files/${j.data.id}`)).status, 404, 'tenant isolation on file download');
});

test('search: finds permitted records only, escapes wildcards, respects permissions', async () => {
  await ok(A.post('/api/v1/customers', { name: '100% Clean Co' })); await ok(A.post('/api/v1/customers', { name: 'Harbor_Special' }));
  const s = (await A.get('/api/v1/search?q=Harbor')).json.results; assert.ok(s.some((x: any) => x.type === 'customers') && s.some((x: any) => x.type === 'properties'));
  assert.equal((await A.get('/api/v1/search?q=' + encodeURIComponent('%'))).status, 422, 'min length'); assert.equal((await A.get('/api/v1/search?q=' + encodeURIComponent('100%'))).json.results.length, 1);
  assert.equal((await A.get('/api/v1/search?q=' + encodeURIComponent('Harbor_S'))).json.results.length, 1, 'underscore is literal, not a wildcard');
  const B = await registerTenant(h, 'Fourth Co', 'd@fourth.test'); assert.equal((await B.get('/api/v1/search?q=Harbor')).json.results.length, 0);
  assert.equal((await A.get("/api/v1/search?q=" + encodeURIComponent("'; DROP TABLE customers;--"))).status, 200); assert.ok(h.db.get('SELECT COUNT(*) n FROM customers')!.n >= 3);
});

test('inventory: movements keep stock consistent, no negative stock, transfers are atomic, history is append-only', async () => {
  const w1 = (await ok(A.post('/api/v1/warehouses', { name: 'Main' }))).data, w2 = (await ok(A.post('/api/v1/warehouses', { name: 'Truck 1' }))).data; const it = (await ok(A.post('/api/v1/inventory-items', { sku: 'PAD-1', name: 'Pads', kind: 'consumable', unit: 'box', reorder_threshold: 5, cost_per_unit: 12.5 }))).data;
  const mv = (b: any) => A.post('/api/v1/inventory/movements', { item_id: it.id, warehouse_id: w1.id, ...b });
  assert.equal((await mv({ kind: 'receipt', quantity: 20, unit_cost: 13 })).status, 201); assert.equal((await mv({ kind: 'issue', quantity: 25 })).status, 409); assert.equal((await mv({ kind: 'issue', quantity: 6, job_id: job.id })).json.on_hand, 14); assert.equal((await mv({ kind: 'issue', quantity: -1 })).status, 422);
  assert.equal((await A.post('/api/v1/inventory/transfer', { item_id: it.id, from_warehouse_id: w1.id, to_warehouse_id: w2.id, quantity: 100 })).status, 409); assert.equal(h.db.get('SELECT COALESCE(SUM(quantity),0) q FROM stock_levels WHERE item_id = ?', [it.id])!.q, 14, 'failed transfer leaves no partial movement');
  assert.equal((await ok(A.post('/api/v1/inventory/transfer', { item_id: it.id, from_warehouse_id: w1.id, to_warehouse_id: w2.id, quantity: 4 }))).in, 4);
  const stock = (await A.get('/api/v1/inventory/stock')).json.data.find((x: any) => x.sku === 'PAD-1'); assert.equal(stock.on_hand, 14); assert.equal(stock.cost_per_unit, 13); assert.equal(stock.value, 14 * 13 * 100);
  assert.equal(h.db.get('SELECT COUNT(*) n FROM inventory_movements WHERE item_id = ?', [it.id])!.n, 4); assert.throws(() => h.db.run('DELETE FROM inventory_movements'), /append-only/); assert.equal((await A.post('/api/v1/stock-levels', { warehouse_id: w1.id, item_id: it.id, quantity: 999 })).status, 403);
  const eq = (await ok(A.post('/api/v1/equipment', { name: 'Surface cleaner 24in', service_every_hours: 50, next_service_hours: 50, fuel_cost_per_hour: 6, wear_reserve_per_hour: 3 }))).data; const u1 = (await ok(A.post(`/api/v1/equipment/${eq.id}/usage`, { hours: 20, job_id: job.id }))).service_due; assert.equal(u1, false);
  await ok(A.post(`/api/v1/equipment/${eq.id}/usage`, { hours: 16 })); const u2 = await ok(A.post(`/api/v1/equipment/${eq.id}/usage`, { hours: 15 })); assert.equal(u2.service_due, true); assert.equal(u2.hours_total, 51); await ok(A.post(`/api/v1/equipment/${eq.id}/maintenance`, { cost: 8000, notes: 'Oil change' })); assert.equal(h.db.get('SELECT next_service_hours n FROM equipment WHERE id = ?', [eq.id])!.n, 101);
});
