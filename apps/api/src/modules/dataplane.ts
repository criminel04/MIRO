import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { storage } from '../storage.ts';
import { dirname, join } from 'node:path';
import type { App, Ctx, Principal } from '../core.ts';
import { need, can } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { HttpError, bad, conflict, forbidden, notFound, nowIso, uuid, UUID_RE } from '../util.ts';
import { createRow, resource, updateRow, outRow } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import { RESOURCES } from '../schema.ts';

// ------------------------------------------------------------------ offline sync
const SYNC_ENTITIES: Record<string, { actions: ('create' | 'update')[]; res: string }> = {
  'time-entries': { actions: ['create'], res: 'time-entries' }, 'work-order-tasks': { actions: ['update'], res: 'work-order-tasks' }, 'job-incidents': { actions: ['create'], res: 'job-incidents' },
  'job-quality-inspections': { actions: ['create'], res: 'job-quality-inspections' }, 'customer-signoffs': { actions: ['create'], res: 'customer-signoffs' }, 'job-zone-actuals': { actions: ['update'], res: 'job-zone-actuals' }, 'zones': { actions: ['update'], res: 'zones' },
};
const FILE_DIR = () => process.env.SITEBID_DATA_DIR ?? join(process.cwd(), 'data');
const MIME_OK: Record<string, { ext: string; magic?: (b: Buffer) => boolean }> = {
  'application/pdf': { ext: 'pdf', magic: (b) => b.subarray(0, 5).toString() === '%PDF-' }, 'image/png': { ext: 'png', magic: (b) => b.subarray(1, 4).toString() === 'PNG' }, 'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  'image/webp': { ext: 'webp', magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' }, 'text/plain': { ext: 'txt', magic: (b) => !b.includes(0) }, 'text/csv': { ext: 'csv', magic: (b) => !b.includes(0) },
};
export const safeName = (n: string) => n.normalize('NFKD').replace(/[^\w.\- ]+/g, '_').replace(/\.{2,}/g, '.').replace(/^[. ]+/, '').slice(0, 120) || 'file';
const esc = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export function registerDataPlane(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  app.guard('sync-operations', () => { throw forbidden('Sync operations are created by POST /sync/push'); });
  app.guard('inventory-movements', (op) => { if (op === 'create') throw forbidden('Use POST /inventory/movements or /inventory/transfer'); });
  app.guard('stock-levels', () => { throw forbidden('Stock levels change only through inventory movements'); });
  app.guard('documents', (op, data) => { for (const k of ['sha256', 'storage_key', 'size', 'mime', 'scan_status']) if (k in data) throw forbidden(`"${k}" is set by the upload pipeline`); if (op === 'create') throw forbidden('Upload documents with POST /files'); });

  const apply = (p: Principal, c: Ctx, o: Row): Row => {
    const cfg = SYNC_ENTITIES[o.entity]; if (!cfg || !cfg.actions.includes(o.action)) return { status: 'rejected', reason: `entity/action not allowed offline: ${o.entity}/${o.action}` };
    if (!can(p, `${cfg.res}:write`)) return { status: 'rejected', reason: `Missing permission ${cfg.res}:write` };
    const r = resource(cfg.res); const a = actorOf(p, c.ip);
    try {
      if (o.action === 'create') { createRow(app, a, p, r, { ...o.payload, id: o.entity_id }); return { status: 'applied' }; }
      const cur = app.db.get(`SELECT * FROM ${r.table} WHERE tenant_id = ? AND id = ?`, [p.tenantId, o.entity_id]); if (!cur) return { status: 'rejected', reason: 'record not found' };
      if (o.base_version !== undefined && o.base_version !== null && cur.version !== o.base_version) return { status: 'conflict', detail: { server: outRow(r, cur), client: o.payload, base_version: o.base_version, server_version: cur.version } };
      const row = updateRow(app, a, p, r, o.entity_id, { ...o.payload, version: cur.version }); return { status: 'applied', version: row.version };
    } catch (e) { if (e instanceof HttpError && e.status === 409 && e.code === 'CONFLICT') return { status: 'conflict', detail: { server: (e.details as any)?.server, client: o.payload } }; if (e instanceof HttpError) return { status: 'rejected', reason: e.message }; if (/FOREIGN KEY|UNIQUE|CHECK|NOT NULL/.test((e as Error).message) || ['23503', '23505', '23514', '23502'].includes((e as { code?: string }).code ?? '')) return { status: 'rejected', reason: 'rejected by database constraint' }; throw e; }
  };
  app.post('/api/v1/sync/push', 'tenant', (c) => {
    const p = need(c, 'sync:push'); const b = c.body ?? {}; if (typeof b.device_id !== 'string' || !b.device_id || !Array.isArray(b.operations) || b.operations.length > 200) throw bad('device_id and operations (max 200) are required');
    const results: Row[] = [];
    for (const o of b.operations as Row[]) {
      if (typeof o.op_id !== 'string' || !o.op_id || !UUID_RE.test(String(o.entity_id ?? ''))) { results.push({ op_id: o.op_id, status: 'rejected', reason: 'op_id and a UUID entity_id are required' }); continue; }
      const prior = app.db.get('SELECT * FROM sync_operations WHERE tenant_id = ? AND op_id = ?', [p.tenantId, o.op_id]);
      if (prior) { results.push({ op_id: o.op_id, status: prior.status, duplicate: true, conflict_id: prior.status === 'conflict' ? prior.id : undefined }); continue; }
      const out = app.db.tx(() => {
        const r = apply(p, c, o); const id = uuid();
        app.db.run('INSERT INTO sync_operations (id,tenant_id,device_id,op_id,entity,entity_id,action,payload,base_version,status,conflict_detail,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', [id, p.tenantId, b.device_id, o.op_id, String(o.entity), o.entity_id, ['create', 'update'].includes(o.action) ? o.action : 'update', JSON.stringify(o.payload ?? {}), o.base_version ?? null, r.status === 'rejected' ? 'rejected' : r.status, r.detail ? JSON.stringify(r.detail) : (r.reason ? JSON.stringify({ reason: r.reason }) : null), nowIso(), nowIso()]);
        return { op_id: o.op_id, ...r, ...(r.status === 'conflict' ? { conflict_id: id } : {}) };
      });
      results.push(out);
    }
    return { results, server_time: nowIso(), applied: results.filter((r) => r.status === 'applied').length, conflicts: results.filter((r) => r.status === 'conflict').length };
  });
  app.get('/api/v1/sync/conflicts', 'tenant', (c) => ({ data: app.db.all(`SELECT id, device_id, op_id, entity, entity_id, payload, base_version, conflict_detail, created_at FROM sync_operations WHERE tenant_id = ? AND status = 'conflict' ORDER BY created_at`, [c.principal!.tenantId]).map((r) => ({ ...r, payload: JSON.parse(r.payload), conflict_detail: JSON.parse(r.conflict_detail) })) }), { perm: 'sync:push' });
  app.post('/api/v1/sync/conflicts/:id/resolve', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'sync:push'); const o = app.db.get(`SELECT * FROM sync_operations WHERE tenant_id = ? AND id = ? AND status = 'conflict'`, [p.tenantId, c.params.id]); if (!o) throw notFound('No open conflict');
    const res = c.body?.resolution; if (!['keep_server', 'keep_client', 'merged'].includes(res)) throw bad('resolution must be keep_server, keep_client or merged');
    const cfg = SYNC_ENTITIES[o.entity]!; const r = resource(cfg.res);
    if (res !== 'keep_server') { const payload = res === 'merged' ? c.body?.merged_payload : JSON.parse(o.payload); if (!payload || typeof payload !== 'object') throw bad('merged_payload is required'); const cur = app.db.get(`SELECT version FROM ${r.table} WHERE tenant_id = ? AND id = ?`, [p.tenantId, o.entity_id])!; updateRow(app, A(c), p, r, o.entity_id, { ...payload, version: cur.version }); }
    app.db.run(`UPDATE sync_operations SET status = 'resolved', resolution = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`, [res, nowIso(), p.tenantId, o.id]); audit(app, A(c), 'sync.conflict_resolved', o.entity, o.entity_id, res); return { ok: true, resolution: res };
  }));
  app.get('/api/v1/sync/pull', 'tenant', (c) => {
    const p = need(c, 'sync:push'); const since = c.query.get('since') ?? '1970-01-01T00:00:00.000Z'; const branch = p.branchId ? ' AND (j.branch_id IS NULL OR j.branch_id = ?)' : ''; const bp = p.branchId ? [p.branchId] : [];
    const jobs = app.db.all(`SELECT j.* FROM jobs j WHERE j.tenant_id = ? AND j.deleted_at IS NULL AND j.status IN ('scheduled','in_progress','on_hold') AND j.updated_at > ?${branch}`, [p.tenantId, since, ...bp]);
    const ids = jobs.map((j) => j.id); const inList = ids.map(() => '?').join(',') || "''";
    return { server_time: nowIso(), jobs: jobs.map((j) => outRow(resource('jobs'), j)), work_orders: app.db.all(`SELECT * FROM work_orders WHERE tenant_id = ? AND job_id IN (${inList})`, [p.tenantId, ...ids]), tasks: app.db.all(`SELECT t.* FROM work_order_tasks t JOIN work_orders w ON w.tenant_id=t.tenant_id AND w.id=t.work_order_id WHERE t.tenant_id = ? AND w.job_id IN (${inList})`, [p.tenantId, ...ids]), zone_actuals: app.db.all(`SELECT * FROM job_zone_actuals WHERE tenant_id = ? AND job_id IN (${inList})`, [p.tenantId, ...ids]) };
  });

  // ------------------------------------------------------------------ secure file upload / download
  app.post('/api/v1/files', 'tenant', async (c) => {
    const p = need(c, 'documents:write'); const buf = c.raw ?? Buffer.alloc(0); const mime = String(c.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase(); const spec = MIME_OK[mime];
    if (!spec) throw new HttpError(415, 'UNSUPPORTED_TYPE', `File type not allowed. Allowed: ${Object.keys(MIME_OK).join(', ')}`); if (!buf.length) throw bad('Empty file'); if (buf.length > 20_000_000) throw new HttpError(413, 'TOO_LARGE', 'File exceeds 20 MB');
    if (!spec.magic!(buf)) throw new HttpError(415, 'CONTENT_MISMATCH', 'File contents do not match the declared type');
    const name = safeName(decodeURIComponent(String(c.headers['x-file-name'] ?? 'upload.' + spec.ext))); const id = uuid(); const key = `${p.tenantId}/${id}.${spec.ext}`;
    // scan BEFORE the object reaches storage (scanner needs a local path, so a private temp file is used)
    let scan: 'clean' | 'infected' | 'skipped' = 'skipped'; const scanner = process.env.SITEBID_SCANNER_CMD;
    if (scanner) { const tmp = join(mkdtempSync(join(tmpdir(), 'sbscan-')), 'f.' + spec.ext); writeFileSync(tmp, buf, { mode: 0o600 }); try { execFileSync(scanner, [tmp], { timeout: 30000 }); scan = 'clean'; } catch (e) { if ((e as any).status === 1) scan = 'infected'; else throw new HttpError(503, 'SCANNER_UNAVAILABLE', 'Malware scanner failed; upload refused'); } finally { rmSync(dirname(tmp), { recursive: true, force: true }); } }
    if (scan === 'infected') throw new HttpError(422, 'MALWARE_DETECTED', 'The file was rejected by the malware scanner');
    const cls = ['internal', 'customer_visible', 'confidential'].includes(String(c.headers['x-classification'])) ? String(c.headers['x-classification']) : 'internal';
    const store = storage(FILE_DIR()); await store.put(p.tenantId, key, buf);
    try {
      return app.db.tx(() => {
        const doc = createRow(app, A(c), null, resource('documents'), { id, name, category: c.headers['x-category'] ? String(c.headers['x-category']).slice(0, 60) : null, mime, size: buf.length, storage_key: key, sha256: createHash('sha256').update(buf).digest('hex'), classification: cls, uploaded_by: p.userId, scan_status: scan, customer_id: c.headers['x-customer-id'] && UUID_RE.test(String(c.headers['x-customer-id'])) ? String(c.headers['x-customer-id']) : null }, { silent: true });
        return { status: 201, body: { data: outRow(resource('documents'), doc), storage: store.kind, scan: scan === 'skipped' ? 'No malware scanner is configured (set SITEBID_SCANNER_CMD); file stored unscanned and hidden from customers.' : scan } };
      });
    } catch (e) { await store.delete(p.tenantId, key).catch(() => {}); throw e; }
  }, { rawBody: true });
  app.get('/api/v1/files/:id', 'tenant', async (c) => {
    const p = need(c, 'documents:read'); const d = app.db.get('SELECT * FROM documents WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, c.params.id]); if (!d || !d.storage_key) throw notFound('File not found');
    if (d.classification === 'confidential' && !can(p, 'documents:view_confidential')) throw forbidden('Confidential document'); if (d.scan_status === 'infected') throw forbidden('Blocked by malware scan');
    const data = await storage(FILE_DIR()).get(p.tenantId, d.storage_key); if (!data) throw notFound('File data missing'); app.db.run('INSERT INTO document_access_log (id,tenant_id,document_id,user_id,action,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [uuid(), p.tenantId, d.id, p.userId, 'download', nowIso(), nowIso()]);
    return { raw: data, contentType: d.mime, headers: { 'Content-Disposition': `attachment; filename="${safeName(d.name)}"`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" } };
  });

  // ------------------------------------------------------------------ global search (permission- and branch-aware)
  const SEARCH: { res: string; cols: string[]; title: string; sub: string; link: string }[] = [
    { res: 'customers', cols: ['name', 'segment'], title: 'name', sub: 'status', link: '/customers/' }, { res: 'properties', cols: ['name', 'address', 'city'], title: 'name', sub: 'address', link: '/properties/' }, { res: 'estimates', cols: ['number', 'title'], title: 'number', sub: 'status', link: '/estimates/' },
    { res: 'proposals', cols: ['number', 'title'], title: 'number', sub: 'status', link: '/proposals/' }, { res: 'contracts', cols: ['number'], title: 'number', sub: 'status', link: '/contracts/' }, { res: 'jobs', cols: ['number'], title: 'number', sub: 'status', link: '/jobs/' },
    { res: 'invoices', cols: ['number'], title: 'number', sub: 'status', link: '/invoices/' }, { res: 'documents', cols: ['name', 'category'], title: 'name', sub: 'category', link: '/documents/' }, { res: 'leads', cols: ['name', 'company', 'email'], title: 'name', sub: 'status', link: '/leads/' }, { res: 'equipment', cols: ['name'], title: 'name', sub: 'category', link: '/equipment/' },
  ];
  app.get('/api/v1/search', 'tenant', (c) => {
    const p = need(c, 'search:global'); const q = (c.query.get('q') ?? '').trim(); if (q.length < 2) throw bad('Type at least 2 characters'); const like = `%${esc(q)}%`; const out: Row[] = [];
    for (const s of SEARCH) {
      if (!can(p, `${s.res}:read`)) continue; const r = RESOURCES.find((x) => x.name === s.res)!;
      const where = [`tenant_id = ?`, r.soft ? 'deleted_at IS NULL' : '1=1', `(${s.cols.map((k) => `${k} LIKE ? ESCAPE '\\'`).join(' OR ')})`, ...(r.branchScoped && p.branchId ? ['(branch_id IS NULL OR branch_id = ?)'] : [])];
      for (const row of app.db.all(`SELECT id, ${s.title} AS t, ${s.sub} AS s FROM ${r.table} WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 5`, [p.tenantId, ...s.cols.map(() => like), ...(r.branchScoped && p.branchId ? [p.branchId] : [])])) out.push({ type: s.res, id: row.id, title: row.t, subtitle: row.s, link: s.link + row.id });
    }
    return { query: q, results: out };
  });

  // ------------------------------------------------------------------ inventory & equipment
  const move = (p: Principal, c: Ctx, m: Row, silent = false) => {
    const q = Number(m.quantity); if (!(Number.isFinite(q) && q !== 0)) throw bad('quantity must be a non-zero number'); if (m.kind !== 'adjustment' && q < 0) throw bad('quantity must be positive for this movement kind');
    const delta = m.kind === 'receipt' || m.kind === 'transfer_in' ? q : m.kind === 'issue' || m.kind === 'transfer_out' ? -q : q;
    const item = app.db.get('SELECT * FROM inventory_items WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, m.item_id]); if (!item) throw notFound('Inventory item not found'); if (!app.db.get('SELECT 1 FROM warehouses WHERE tenant_id = ? AND id = ?', [p.tenantId, m.warehouse_id])) throw notFound('Warehouse not found');
    const cur = app.db.get('SELECT * FROM stock_levels WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?', [p.tenantId, m.warehouse_id, m.item_id]); const next = (cur?.quantity ?? 0) + delta; if (next < -1e-9) throw conflict(`Insufficient stock: ${cur?.quantity ?? 0} on hand`);
    if (cur) app.db.run('UPDATE stock_levels SET quantity = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [next, nowIso(), p.tenantId, cur.id]); else app.db.run('INSERT INTO stock_levels (id,tenant_id,warehouse_id,item_id,quantity,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [uuid(), p.tenantId, m.warehouse_id, m.item_id, next, nowIso(), nowIso()]);
    const row = createRow(app, actorOf(p, c.ip), null, resource('inventory-movements'), { item_id: m.item_id, warehouse_id: m.warehouse_id, kind: m.kind, quantity: q, unit_cost: m.unit_cost ?? item.cost_per_unit, job_id: m.job_id ?? null, ref_id: m.ref_id ?? null, note: m.note ?? null }, { silent });
    if (m.kind === 'receipt' && m.unit_cost !== undefined && m.unit_cost !== item.cost_per_unit) app.db.run('UPDATE inventory_items SET cost_per_unit = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [m.unit_cost, nowIso(), p.tenantId, item.id]);
    return { movement: row, on_hand: next };
  };
  app.post('/api/v1/inventory/movements', 'tenant', (c) => app.db.tx(() => ({ status: 201, body: move(need(c, 'inventory-items:write'), c, c.body ?? {}) })));
  app.post('/api/v1/inventory/transfer', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'inventory-items:write'); const b = c.body ?? {}; if (b.from_warehouse_id === b.to_warehouse_id) throw bad('Source and destination must differ'); const out = move(p, c, { item_id: b.item_id, warehouse_id: b.from_warehouse_id, kind: 'transfer_out', quantity: b.quantity, note: b.note }); const inn = move(p, c, { item_id: b.item_id, warehouse_id: b.to_warehouse_id, kind: 'transfer_in', quantity: b.quantity, note: b.note }); return { status: 201, body: { out: out.on_hand, in: inn.on_hand } }; }));
  app.get('/api/v1/inventory/stock', 'tenant', (c) => { const p = c.principal!; const rows = app.db.all(`SELECT i.id, i.sku, i.name, i.unit, i.reorder_threshold, i.cost_per_unit, COALESCE(SUM(s.quantity),0) AS on_hand FROM inventory_items i LEFT JOIN stock_levels s ON s.tenant_id=i.tenant_id AND s.item_id=i.id WHERE i.tenant_id = ? AND i.deleted_at IS NULL GROUP BY i.id ORDER BY i.name`, [p.tenantId]).map((r) => ({ ...r, below_reorder: r.reorder_threshold > 0 && r.on_hand < r.reorder_threshold, value: Math.round(r.on_hand * r.cost_per_unit * 100) })); return { data: rows, valuation_basis: 'on-hand quantity x latest recorded unit cost (display units x 100 = minor units)' }; }, { perm: 'inventory-items:read' });
  app.post('/api/v1/equipment/:id/usage', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'equipment-usage:write'); const e = app.db.get('SELECT * FROM equipment WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, c.params.id]); if (!e) throw notFound('Equipment not found'); const h = Number(c.body?.hours); if (!(h > 0 && h <= 24)) throw bad('hours must be > 0 and <= 24');
    const row = createRow(app, A(c), null, resource('equipment-usage'), { equipment_id: e.id, job_id: c.body?.job_id ?? null, hours: h, used_on: c.body?.used_on ?? nowIso().slice(0, 10) }, { silent: true }); const total = e.hours_total + h; app.db.run('UPDATE equipment SET hours_total = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [total, nowIso(), p.tenantId, e.id]);
    const due = e.next_service_hours != null && total >= e.next_service_hours; if (due) app.emit(p.tenantId, 'equipment.service_due', { id: e.id, name: e.name, hours_total: total, next_service_hours: e.next_service_hours }, `equipment.service_due:${e.id}:${e.next_service_hours}`);
    return { status: 201, body: { data: row, hours_total: total, service_due: due, wear_reserve_cost: Math.round(h * e.wear_reserve_per_hour * 100), fuel_or_energy_cost: Math.round(h * e.fuel_cost_per_hour * 100) } };
  }));
  app.post('/api/v1/equipment/:id/maintenance', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'equipment-maintenance:write'); const e = app.db.get('SELECT * FROM equipment WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, c.params.id]); if (!e) throw notFound('Equipment not found'); const row = createRow(app, A(c), null, resource('equipment-maintenance'), { equipment_id: e.id, performed_on: c.body?.performed_on ?? nowIso().slice(0, 10), hours_at: e.hours_total, cost: c.body?.cost ?? 0, notes: c.body?.notes ?? null }, { silent: true }); if (e.service_every_hours) app.db.run('UPDATE equipment SET next_service_hours = ?, status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [e.hours_total + e.service_every_hours, 'active', nowIso(), p.tenantId, e.id]); return { status: 201, body: { data: row } }; }));
}
moduleRegistrars.push(registerDataPlane);
