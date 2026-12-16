import { createHash } from 'node:crypto';
import { storage } from '../storage.ts';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { App, Ctx } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit, verifyAuditChain } from '../audit.ts';
import { bad, conflict, forbidden, notFound, nowIso, sha256, uuid, UUID_RE, addDays } from '../util.ts';
import { moduleRegistrars } from '../app.ts';

export const BUNDLE_FORMAT = 'sitebid-pro-tenant-export';
export const BUNDLE_VERSION = 1;
const FILE_DIR = () => process.env.SITEBID_DATA_DIR ?? join(process.cwd(), 'data');
/** Never exported: credentials, sessions, hashed keys, webhook secrets, device queues, hash-chained audit (exported separately, not restored). */
const EXCLUDED = new Set(['sessions', 'login_history', 'password_resets', 'api_keys', 'audit_logs', 'memberships', 'schema_migrations', 'webhook_subscriptions', 'webhook_deliveries', 'sync_operations', 'tenant_feature_flags', 'subscriptions', 'billing_events', 'platform_payments', 'platform_tickets', 'security_alerts']);
/** Kept when a tenant is purged: billing/payment history and support history are business records of the platform operator (retention is the operator's legal decision). */
const RETAINED_ON_PURGE = new Set(['subscriptions', 'billing_events', 'platform_payments', 'platform_tickets']);

export function tenantTables(app: App, includeExcluded = false): string[] {
  const names = app.db.tables();
  const have = names.filter((t) => app.db.columns(t).includes('tenant_id') && (includeExcluded || !EXCLUDED.has(t)));
  const set = new Set(have); const deps = new Map<string, Set<string>>();
  for (const t of have) deps.set(t, new Set(app.db.foreignKeys(t).map((f) => f.table).filter((x) => x !== t && set.has(x))));
  const out: string[] = [], done = new Set<string>(); let progress = true;
  while (out.length < have.length && progress) { progress = false; for (const t of have) { if (done.has(t)) continue; if ([...deps.get(t)!].every((d) => done.has(d))) { out.push(t); done.add(t); progress = true; } } }
  for (const t of have) if (!done.has(t)) out.push(t);
  return out;
}
const tableCols = (app: App, t: string) => app.db.columns(t);

export function buildExport(app: App, tenantId: string): Row {
  const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [tenantId])!; const tables: Record<string, Row[]> = {}, counts: Record<string, number> = {};
  for (const name of tenantTables(app)) { const rows = app.db.all(`SELECT * FROM ${name} WHERE tenant_id = ? ORDER BY rowid`, [tenantId]); tables[name] = rows; counts[name] = rows.length; }
  const files: Row[] = []; let bytes = 0; const missing: string[] = [];
  const localStore = storage(FILE_DIR()).kind === 'local';
  for (const d of tables.documents ?? []) { if (!d.storage_key) continue; if (!localStore) { missing.push(d.id); continue; } const p = join(FILE_DIR(), 'files', d.storage_key); if (!existsSync(p)) { missing.push(d.id); continue; } const b = readFileSync(p); bytes += b.length; if (bytes > 60_000_000) { missing.push(d.id); continue; } files.push({ document_id: d.id, storage_key: d.storage_key, b64: b.toString('base64') }); }
  const audit_rows = app.db.all('SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY rowid', [tenantId]);
  const body = { tables, counts }; const checksum = sha256(JSON.stringify(body));
  const { id: _i, ...tenant } = t;
  return { format: BUNDLE_FORMAT, format_version: BUNDLE_VERSION, exported_at: nowIso(), source_tenant_id: tenantId, schema_migrations: app.db.all('SELECT name FROM schema_migrations ORDER BY name').map((r) => r.name), tenant, ...body, checksum, files, files_not_included: missing, audit: { chain: verifyAuditChain(app, tenantId), rows: audit_rows },
    excluded_tables: [...EXCLUDED], notes: ['Credentials, sessions, API keys, webhook secrets and MFA seeds are never exported.', 'Memberships are not exported; the restoring user becomes owner of the restored workspace.', 'Ids are re-generated on restore; ids embedded inside JSON snapshot columns are left untouched so that historical hashes still verify.', 'File bytes are exported only when storage is local; with object storage (SITEBID_STORAGE=s3) documents are listed under files_not_included and must be backed up with the bucket.', 'The audit log is exported as evidence but is not re-imported; the restored workspace starts a new chain.'] };
}

interface Problem { table?: string; row?: string; problem: string }
export function verifyBundle(app: App, b: any): { ok: boolean; problems: Problem[]; counts: Record<string, number> } {
  const problems: Problem[] = []; const counts: Record<string, number> = {};
  if (!b || b.format !== BUNDLE_FORMAT) return { ok: false, problems: [{ problem: 'Not a SITEBID PRO tenant export' }], counts };
  if (b.format_version !== BUNDLE_VERSION) problems.push({ problem: `Unsupported format_version ${b.format_version}` });
  const known = new Set(app.db.all('SELECT name FROM schema_migrations').map((r) => r.name)); for (const m of b.schema_migrations ?? []) if (!known.has(m)) problems.push({ problem: `Export was made with a newer migration (${m})` });
  if (sha256(JSON.stringify({ tables: b.tables, counts: b.counts })) !== b.checksum) problems.push({ problem: 'Checksum mismatch: the export was modified or damaged' });
  const allowed = new Set(tenantTables(app)); const ids = new Map<string, Set<string>>();
  for (const [t, rows] of Object.entries<any[]>(b.tables ?? {})) {
    if (!allowed.has(t)) { problems.push({ table: t, problem: 'Unknown or non-restorable table' }); continue; }
    const cols = new Set(tableCols(app, t)); counts[t] = rows.length; if (b.counts?.[t] !== rows.length) problems.push({ table: t, problem: 'Declared count differs from rows' });
    ids.set(t, new Set(rows.map((r) => r.id).filter(Boolean)));
    for (const r of rows) for (const k of Object.keys(r)) if (!cols.has(k)) problems.push({ table: t, row: r.id, problem: `Unknown column ${k}` });
  }
  for (const [t, rows] of Object.entries<any[]>(b.tables ?? {})) {
    if (!allowed.has(t)) continue;
    for (const f of app.db.foreignKeys(t)) { const to = f.table as string; if (f.from === 'tenant_id' || !ids.has(to) && !(b.tables?.[to])) continue; for (const r of rows) { const v = r[f.from]; if (v != null && !ids.get(to)?.has(v)) problems.push({ table: t, row: r.id, problem: `${f.from} -> ${to} not found in export` }); } }
  }
  const docs = new Map<string, any>((b.tables?.documents ?? []).map((d: any) => [d.id, d]));
  for (const f of b.files ?? []) { const d = docs.get(f.document_id); if (!d) problems.push({ problem: `file for unknown document ${f.document_id}` }); else if (createHash('sha256').update(Buffer.from(f.b64, 'base64')).digest('hex') !== d.sha256) problems.push({ table: 'documents', row: d.id, problem: 'file content does not match recorded sha256' }); }
  return { ok: problems.length === 0, problems: problems.slice(0, 200), counts };
}

export function restoreBundle(app: App, b: any, userId: string, name: string | null, ip = ''): Row {
  const v = verifyBundle(app, b); if (!v.ok) throw bad('Export failed verification', { problems: v.problems.slice(0, 20) });
  return app.db.tx(() => {
    const newTenant = uuid(), now = nowIso(); const idMap = new Map<string, string>(); idMap.set(b.source_tenant_id, newTenant);
    for (const rows of Object.values<any[]>(b.tables)) for (const r of rows) if (r.id) idMap.set(r.id, uuid());
    const src = b.tenant; let slug = `${String(src.slug).slice(0, 40)}-restored`; if (app.db.get('SELECT 1 FROM tenants WHERE slug = ?', [slug])) slug += '-' + uuid().slice(0, 6);
    app.db.run('INSERT INTO tenants (id,name,slug,status,plan_key,country,currency,locale,timezone,unit_system,tax_display_mode,retention_days,data_region,brand_color,brand_name,is_demo,trial_ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [newTenant, name ?? `${src.name} (restored)`, slug, 'active', src.plan_key, src.country, src.currency, src.locale, src.timezone, src.unit_system, src.tax_display_mode, src.retention_days, src.data_region, src.brand_color ?? null, src.brand_name ?? null, src.is_demo ?? 0, addDays(now, 30), now, now]);
    app.db.deferForeignKeys();
    const order = tenantTables(app); const inserted: Record<string, number> = {}; const mapVal = (x: any) => (typeof x === 'string' && idMap.has(x) ? idMap.get(x)! : x);
    for (const t of order) {
      const rows: any[] = b.tables[t] ?? []; if (!rows.length) continue; const cols = Object.keys(rows[0]);
      const insSql = `INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
      for (const r of rows) { const vals = cols.map((c) => { if (c === 'storage_key' && r[c]) return String(r[c]).replace(b.source_tenant_id, newTenant).replace(r.id, idMap.get(r.id)!); return c === 'tenant_id' ? newTenant : c === 'created_by' || c === 'uploaded_by' || c === 'user_id' || c === 'owner_user_id' ? r[c] : mapVal(r[c]); }); app.db.run(insSql, vals); }
      inserted[t] = rows.length;
    }
    for (const f of (storage(FILE_DIR()).kind === 'local' ? b.files ?? [] : [])) { const d = b.tables.documents.find((x: any) => x.id === f.document_id); const key = String(d.storage_key).replace(b.source_tenant_id, newTenant).replace(d.id, idMap.get(d.id)!); if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.[a-z0-9]+$/.test(key)) continue; mkdirSync(join(FILE_DIR(), 'files', newTenant), { recursive: true, mode: 0o700 }); writeFileSync(join(FILE_DIR(), 'files', key), Buffer.from(f.b64, 'base64'), { mode: 0o600 }); }
    const owner = app.db.get(`SELECT id FROM roles WHERE tenant_id = ? AND key = 'owner'`, [newTenant]); if (!owner) throw bad('Export has no owner role');
    app.db.run('INSERT INTO memberships (tenant_id,user_id,role_id,created_at) VALUES (?,?,?,?)', [newTenant, userId, owner.id, now]);
    const viol = app.db.checkForeignKeys().filter((r) => !r.table || tenantTables(app).includes(r.table));
    if (viol.length) throw bad(`Restore would leave ${viol.length} broken relationship(s); nothing was changed`, { sample: viol.slice(0, 5) });
    const counts: Record<string, number> = {}; let match = true; for (const t of order) { counts[t] = app.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [newTenant])!.n; if (counts[t] !== (b.counts[t] ?? 0)) match = false; }
    audit(app, { tenantId: newTenant, userId, kind: 'user', ip }, 'tenant.restore', 'tenants', newTenant, `restored from export of ${b.source_tenant_id} made ${b.exported_at}; source audit chain ok=${b.audit?.chain?.ok}`);
    return { tenant_id: newTenant, counts, counts_match: match, relationship_violations: 0, files_restored: (b.files ?? []).length, memberships: 'only the restoring user (as owner); invite others again', webhooks: 'not restored; secrets are never exported - register them again' };
  });
}

/** Physically deletes a tenant's rows (append-only delete triggers are dropped and re-created inside one transaction that rolls back on any error). */
export function purgeTenant(app: App, tenantId: string, actorUserId: string | null): Row {
  return app.db.tx(() => {
    const tables = tenantTables(app, true).filter((t) => !RETAINED_ON_PURGE.has(t)).reverse(); const deleted: Record<string, number> = {};
    app.db.withPurgeMode(() => { app.db.deferForeignKeys(); for (const t of tables) { const r = app.db.run(`DELETE FROM ${t} WHERE tenant_id = ?`, [tenantId]); if (Number(r.changes)) deleted[t] = Number(r.changes); } });
    rmSync(join(FILE_DIR(), 'files', tenantId), { recursive: true, force: true });
    app.db.run(`UPDATE tenants SET name = 'Deleted workspace', slug = ?, brand_name = NULL, brand_color = NULL, custom_domain = NULL, logo_document_id = NULL, status = 'closed', updated_at = ? WHERE id = ?`, [`deleted-${tenantId.slice(0, 8)}`, nowIso(), tenantId]);
    audit(app, { tenantId: null, userId: actorUserId, kind: 'platform' }, 'tenant.purged', 'tenants', tenantId, `rows deleted: ${Object.values(deleted).reduce((a, b) => a + b, 0)}`);
    return { deleted_rows: deleted, remaining: tables.reduce((s, t) => s + app.db.get(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`, [tenantId])!.n, 0) };
  });
}

export function registerDataops(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  app.get('/api/v1/admin/export', 'tenant', (c) => { const p = need(c, 'data:export'); const b = buildExport(app, p.tenantId); audit(app, A(c), 'data.export', 'tenants', p.tenantId, `${Object.values(b.counts as Record<string, number>).reduce((x, y) => x + y, 0)} rows`); return { raw: JSON.stringify(b), contentType: 'application/json', headers: { 'Content-Disposition': `attachment; filename="sitebid-export-${new Date().toISOString().slice(0, 10)}.json"` } }; });
  app.post('/api/v1/admin/restore/verify', 'tenant', (c) => { need(c, 'data:restore'); let b: any; try { b = JSON.parse((c.raw ?? Buffer.alloc(0)).toString('utf8')); } catch { throw bad('Body must be an export JSON file'); } return verifyBundle(app, b); }, { rawBody: true });
  app.post('/api/v1/admin/restore', 'tenant', (c) => { const p = need(c, 'data:restore'); let b: any; try { b = JSON.parse((c.raw ?? Buffer.alloc(0)).toString('utf8')); } catch { throw bad('Body must be an export JSON file'); } const name = c.query.get('name'); return { status: 201, body: restoreBundle(app, b, p.userId!, name ? name.slice(0, 120) : null, c.ip) }; }, { rawBody: true });
  app.post('/api/v1/admin/deletion-request', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'admin:settings'); if (p.roleKey !== 'owner') throw forbidden('Only a workspace owner can request deletion'); const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [p.tenantId])!; if (c.body?.confirm !== t.slug) throw bad('Type the workspace slug in "confirm"'); if (c.body?.export_acknowledged !== true) throw bad('export_acknowledged must be true: download your export first');
    app.db.run(`UPDATE tenants SET status = 'closed', updated_at = ? WHERE id = ?`, [nowIso(), p.tenantId]); audit(app, A(c), 'tenant.deletion_requested', 'tenants', p.tenantId, 'workspace closed'); return { ok: true, status: 'closed', note: 'The workspace is closed immediately. A platform administrator purges the data (POST /api/v1/platform/tenants/:id/purge) after your retention agreement.' };
  }));
  app.post('/api/v1/platform/tenants/:id/purge', 'platform', (c) => { const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [c.params.id]); if (!t) throw notFound('Tenant not found'); if (t.status !== 'closed') throw conflict('Only closed workspaces can be purged'); if (c.body?.confirm !== t.slug) throw bad('Type the tenant slug in "confirm"'); return purgeTenant(app, t.id, c.principal!.userId); });
}
moduleRegistrars.push(registerDataops);
