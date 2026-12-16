import type { App, Ctx, Principal } from './core.ts';
import type { Row } from './db.ts';
import type { Col, Resource } from './dsl.ts';
import { byName } from './schema.ts';
import { HttpError, UUID_RE, bad, conflict, forbidden, notFound, nowIso, uuid } from './util.ts';
import { audit, actorOf } from './audit.ts';
import type { Actor } from './audit.ts';

const SYS = new Set(['id', 'tenant_id', 'version', 'created_at', 'updated_at', 'created_by', 'deleted_at']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function coerce(col: Col, v: unknown): unknown {
  if (v === null || v === undefined || v === '') { if (col.required) throw bad(`"${col.name}" is required`); return null; }
  switch (col.kind) {
    case 'text': case 'ref': if (typeof v !== 'string') throw bad(`"${col.name}" must be text`); if (v.length > 20000) throw bad(`"${col.name}" is too long`); return v;
    case 'int': { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw bad(`"${col.name}" must be a whole number`); return n; }
    case 'num': { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; if (typeof n !== 'number' || !Number.isFinite(n)) throw bad(`"${col.name}" must be a number`); return n; }
    case 'bool': if (v === true || v === 1 || v === '1' || v === 'true') return 1; if (v === false || v === 0 || v === '0' || v === 'false') return 0; throw bad(`"${col.name}" must be true or false`);
    case 'date': if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(v))) throw bad(`"${col.name}" must be a date YYYY-MM-DD`); return v;
    case 'ts': if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw bad(`"${col.name}" must be an ISO timestamp`); return v;
    case 'json': return typeof v === 'string' ? v : JSON.stringify(v);
    case 'enum': if (typeof v !== 'string' || !col.enumValues!.includes(v)) throw bad(`"${col.name}" must be one of ${col.enumValues!.join(', ')}`); return v;
  }
}
export function outRow(r: Resource, row: Row | undefined): Row | undefined {
  if (!row) return row;
  const o: Row = { ...row };
  for (const c of r.cols) {
    if (c.kind === 'json' && typeof o[c.name] === 'string') { try { o[c.name] = JSON.parse(o[c.name]); } catch { /* keep raw */ } }
    if (c.kind === 'bool' && o[c.name] !== null && o[c.name] !== undefined) o[c.name] = !!o[c.name];
  }
  delete o.tenant_id;
  return o;
}
export function resource(name: string): Resource { const r = byName.get(name); if (!r) throw notFound('Unknown resource'); return r; }
function branchClause(r: Resource, p: Principal | null): { sql: string; params: any[] } {
  if (r.branchScoped && p?.branchId) return { sql: ' AND (branch_id = ? OR branch_id IS NULL)', params: [p.branchId] };
  return { sql: '', params: [] };
}
function customerClause(r: Resource, p: Principal | null): { sql: string; params: any[] } {
  if (p?.customerId) throw forbidden('Portal users cannot use staff endpoints');
  return { sql: '', params: [] };
}

export interface ListOpts { limit?: number; offset?: number; q?: string; sort?: string; filters?: Record<string, string>; includeDeleted?: boolean; }
export function listRows(app: App, p: Principal, r: Resource, o: ListOpts = {}) {
  customerClause(r, p);
  const where = ['tenant_id = ?']; const params: any[] = [p.tenantId];
  if (r.soft && !o.includeDeleted) where.push('deleted_at IS NULL');
  const b = branchClause(r, p); if (b.sql) { where.push(b.sql.slice(5)); params.push(...b.params); }
  for (const [k, v] of Object.entries(o.filters ?? {})) {
    const col = r.cols.find((c) => c.name === k); if (!col && !['id', 'created_at'].includes(k)) throw bad(`Cannot filter on "${k}"`);
    where.push(`${k} = ?`); params.push(col ? (coerce({ ...col, required: false }, v) as any) : v);
  }
  if (o.q && r.search.length) { where.push('(' + r.search.map((s) => `${s} LIKE ? ESCAPE '\\'`).join(' OR ') + ')'); const like = `%${o.q.replace(/[\\%_]/g, (m) => '\\' + m)}%`; r.search.forEach(() => params.push(like)); }
  let order = 'created_at DESC, id';
  if (o.sort) { const desc = o.sort.startsWith('-'); const k = o.sort.replace(/^-/, ''); if (r.cols.some((c) => c.name === k) || ['created_at', 'updated_at'].includes(k)) order = `${k} ${desc ? 'DESC' : 'ASC'}, id`; else throw bad(`Cannot sort by "${k}"`); }
  const limit = Math.min(Math.max(o.limit ?? 50, 1), 200), offset = Math.max(o.offset ?? 0, 0);
  const total = app.db.get(`SELECT COUNT(*) AS n FROM ${r.table} WHERE ${where.join(' AND ')}`, params)!.n as number;
  const rows = app.db.all(`SELECT * FROM ${r.table} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, limit, offset]);
  return { data: rows.map((x) => outRow(r, x)), page: { limit, offset, total } };
}
export function getRow(app: App, p: Principal, r: Resource, id: string, opts: { includeDeleted?: boolean } = {}): Row {
  customerClause(r, p);
  const b = branchClause(r, p);
  const row = app.db.get(`SELECT * FROM ${r.table} WHERE tenant_id = ? AND id = ?${r.soft && !opts.includeDeleted ? ' AND deleted_at IS NULL' : ''}${b.sql}`, [p.tenantId, id, ...b.params]);
  if (!row) throw notFound(`${r.name} not found`);
  return outRow(r, row)!;
}
export function validateBody(r: Resource, data: Row, mode: 'create' | 'update'): Row {
  const out: Row = {};
  for (const k of Object.keys(data)) {
    if (SYS.has(k) && !(mode === 'create' && k === 'id')) { if (k === 'version' && mode === 'update') continue; throw bad(`"${k}" cannot be set directly`); }
    if (k === 'id') continue;
    if (!r.cols.some((c) => c.name === k)) throw bad(`Unknown field "${k}" for ${r.name}`);
  }
  for (const c of r.cols) {
    if (c.name in data) out[c.name] = coerce(c, data[c.name]);
    else if (mode === 'create') { if (c.required && c.def === undefined) throw bad(`"${c.name}" is required`); if (c.def !== undefined) out[c.name] = c.kind === 'text' || c.kind === 'enum' || c.kind === 'date' || c.kind === 'ts' ? c.def : Number(c.def); }
  }
  return out;
}
export function createRow(app: App, a: Actor, p: Principal | null, r: Resource, data: Row, opts: { forceId?: string; silent?: boolean } = {}): Row {
  const tenantId = a.tenantId; if (!tenantId) throw bad('No tenant');
  if (p) app.guards.get(r.name)?.('create', data, undefined, p);
  const v = validateBody(r, data, 'create');
  if (r.branchScoped && p?.branchId) { if (v.branch_id && v.branch_id !== p.branchId) throw forbidden('Outside your branch'); v.branch_id = p.branchId; }
  let id = opts.forceId ?? uuid();
  if (data.id !== undefined) { if (typeof data.id !== 'string' || !UUID_RE.test(data.id)) throw bad('Client-supplied id must be a UUID'); id = data.id; }
  const now = nowIso(); const cols = ['id', 'tenant_id', 'created_at', 'updated_at', 'created_by', ...Object.keys(v)];
  try { app.db.run(`INSERT INTO ${r.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, [id, tenantId, now, now, a.userId, ...Object.values(v)]); }
  catch (e) { if (/UNIQUE constraint failed: \w+\.id/.test((e as Error).message) || ((e as { code?: string }).code === '23505' && /_pkey$/.test((e as { constraint?: string }).constraint ?? ''))) throw conflict('Identifier already in use'); throw e; }
  const row = outRow(r, app.db.get(`SELECT * FROM ${r.table} WHERE tenant_id = ? AND id = ?`, [tenantId, id]))!;
  audit(app, a, `${r.name}.create`, r.name, id, String(v.name ?? v.number ?? v.title ?? ''));
  if (!opts.silent) app.emit(tenantId, `${r.name}.created`, row);
  return row;
}
export function updateRow(app: App, a: Actor, p: Principal | null, r: Resource, id: string, data: Row, opts: { silent?: boolean } = {}): Row {
  if (r.immutable) throw new HttpError(409, 'IMMUTABLE', `${r.name} records are immutable; create a new version instead`);
  const tenantId = a.tenantId!;
  const cur = app.db.get(`SELECT * FROM ${r.table} WHERE tenant_id = ? AND id = ?${r.soft ? ' AND deleted_at IS NULL' : ''}${branchClause(r, p).sql}`, [tenantId, id, ...branchClause(r, p).params]);
  if (!cur) throw notFound(`${r.name} not found`);
  if (data.version === undefined) throw bad('"version" is required for updates (optimistic concurrency)');
  if (Number(data.version) !== cur.version) throw conflict('The record was changed by someone else', { server: outRow(r, cur), yourVersion: data.version });
  const { version: _v, ...rest } = data;
  if (p) app.guards.get(r.name)?.('update', rest, cur, p);
  const v = validateBody(r, rest, 'update');
  for (const k of Object.keys(v)) { const col = r.cols.find((c) => c.name === k)!; if (col.required && v[k] === null) throw bad(`"${k}" is required`); }
  if (r.branchScoped && p?.branchId && v.branch_id && v.branch_id !== p.branchId) throw forbidden('Outside your branch');
  const keys = Object.keys(v);
  if (!keys.length) return outRow(r, cur)!;
  const res = app.db.run(`UPDATE ${r.table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ? AND version = ?`, [...Object.values(v), nowIso(), tenantId, id, cur.version]);
  if (Number(res.changes) !== 1) throw conflict('The record was changed by someone else');
  const row = outRow(r, app.db.get(`SELECT * FROM ${r.table} WHERE tenant_id = ? AND id = ?`, [tenantId, id]))!;
  audit(app, a, `${r.name}.update`, r.name, id, keys.join(','));
  if (!opts.silent) app.emit(tenantId, `${r.name}.updated`, { ...row, _changed: keys, _before: outRow(r, cur) });
  return row;
}
export function deleteRow(app: App, a: Actor, p: Principal | null, r: Resource, id: string): void {
  if (r.immutable || r.noDelete) throw new HttpError(409, 'IMMUTABLE', `${r.name} records cannot be deleted`);
  const tenantId = a.tenantId!;
  const cur = app.db.get(`SELECT * FROM ${r.table} WHERE tenant_id = ? AND id = ?${r.soft ? ' AND deleted_at IS NULL' : ''}${branchClause(r, p).sql}`, [tenantId, id, ...branchClause(r, p).params]);
  if (!cur) throw notFound(`${r.name} not found`);
  if (r.soft) app.db.run(`UPDATE ${r.table} SET deleted_at = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`, [nowIso(), nowIso(), tenantId, id]);
  else app.db.run(`DELETE FROM ${r.table} WHERE tenant_id = ? AND id = ?`, [tenantId, id]);
  audit(app, a, `${r.name}.delete`, r.name, id, r.soft ? 'soft' : 'hard');
  app.emit(tenantId, `${r.name}.deleted`, { id });
}

/** Register /api/v1/<resource> CRUD for every resource, permission-checked server-side. */
export function registerCrud(app: App, resources: Resource[], skip: Set<string> = new Set()) {
  for (const r of resources) {
    if (skip.has(r.name)) continue;
    const base = `/api/v1/${r.name}`;
    app.get(base, 'tenant', (c: Ctx) => {
      const filters: Record<string, string> = {}; for (const [k, v] of c.query) if (k.startsWith('f_')) filters[k.slice(2)] = v;
      return listRows(app, c.principal!, r, { limit: Number(c.query.get('limit') ?? 50), offset: Number(c.query.get('offset') ?? 0), q: c.query.get('q') ?? undefined, sort: c.query.get('sort') ?? undefined, filters, includeDeleted: c.query.get('include_deleted') === '1' });
    }, { perm: `${r.name}:read` });
    app.get(`${base}/:id`, 'tenant', (c: Ctx) => ({ data: getRow(app, c.principal!, r, c.params.id!) }), { perm: `${r.name}:read` });
    app.post(base, 'tenant', (c: Ctx) => app.db.tx(() => ({ status: 201, body: { data: createRow(app, actorOf(c.principal, c.ip), c.principal, r, c.body) } })), { perm: `${r.name}:write` });
    if (!r.immutable) app.patch(`${base}/:id`, 'tenant', (c: Ctx) => app.db.tx(() => ({ data: updateRow(app, actorOf(c.principal, c.ip), c.principal, r, c.params.id!, c.body) })), { perm: `${r.name}:write` });
    if (!r.immutable && !r.noDelete) app.del(`${base}/:id`, 'tenant', (c: Ctx) => app.db.tx(() => { deleteRow(app, actorOf(c.principal, c.ip), c.principal, r, c.params.id!); return { status: 200, body: { ok: true } }; }), { perm: `${r.name}:delete` });
  }
}
