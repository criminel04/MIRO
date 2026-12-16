import type { IncomingMessage, ServerResponse } from 'node:http';
import { Db } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbidden, notFound, nowIso, sha256, unauth, uuid } from './util.ts';

export interface Principal {
  kind: 'user' | 'api_key';
  userId: string | null; tenantId: string; roleId: string; roleKey: string;
  permissions: Set<string>; branchId: string | null; customerId: string | null;
  isPlatformAdmin: boolean; sessionId: string | null; apiKeyId: string | null; mfaVerified: boolean; mfaEnabled?: boolean;
}
export interface Ctx {
  app: App; db: Db; method: string; path: string; query: URLSearchParams; params: Record<string, string>;
  body: any; raw: Buffer | null; headers: IncomingMessage['headers']; ip: string; principal: Principal | null;
  setCookie: string[]; responseHeaders: Record<string, string>;
}
export interface Reply { status?: number; body?: unknown; raw?: Buffer | string; contentType?: string; headers?: Record<string, string>; }
export type Handler = (c: Ctx) => Reply | unknown | Promise<Reply | unknown>;
export type AuthMode = 'none' | 'user' | 'tenant' | 'platform';
interface Route { method: string; re: RegExp; keys: string[]; handler: Handler; auth: AuthMode; perm?: string | string[]; rate?: string; rawBody?: boolean; allowPortal?: boolean; }

export const can = (p: Principal | null, perm: string): boolean => !!p && p.permissions.has(perm);
export function need(c: Ctx, perm: string): Principal {
  const p = c.principal; if (!p) throw unauth();
  if (!p.permissions.has(perm)) throw forbidden(`Missing permission ${perm}`);
  return p;
}
export function tenantOf(c: Ctx): string { if (!c.principal) throw unauth(); return c.principal.tenantId; }

type Listener = (tenantId: string, type: string, payload: Row, id: string) => void;
export class App {
  db: Db; routes: Route[] = []; listeners: Listener[] = []; rate = new Map<string, number[]>();
  production: boolean;
  hooks: Record<string, (...a: any[]) => any> = {};
  /** Per-resource guards run for user/API-originated writes (not for internal system writes). Throw to refuse. */
  guards = new Map<string, (op: 'create' | 'update', data: Row, cur: Row | undefined, p: Principal) => void>();
  guard(resource: string, fn: (op: 'create' | 'update', data: Row, cur: Row | undefined, p: Principal) => void) { this.guards.set(resource, fn); }
  constructor(db: Db, opts: { production?: boolean } = {}) { this.db = db; this.production = !!opts.production; }
  route(method: string, pattern: string, auth: AuthMode, handler: Handler, o: { perm?: string | string[]; rate?: string; rawBody?: boolean; allowPortal?: boolean } = {}) {
    const keys: string[] = [];
    const re = new RegExp('^' + pattern.replace(/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handler, auth, ...o });
  }
  get(p: string, a: AuthMode, h: Handler, o = {}) { this.route('GET', p, a, h, o); }
  post(p: string, a: AuthMode, h: Handler, o = {}) { this.route('POST', p, a, h, o); }
  patch(p: string, a: AuthMode, h: Handler, o = {}) { this.route('PATCH', p, a, h, o); }
  del(p: string, a: AuthMode, h: Handler, o = {}) { this.route('DELETE', p, a, h, o); }
  on(l: Listener) { this.listeners.push(l); }

  /** Domain event. Persisted side effects (workflows, webhooks) are queued by listeners inside the caller's transaction. */
  emit(tenantId: string, type: string, payload: Row, eventId?: string): string {
    const id = eventId ?? uuid();
    for (const l of this.listeners) l(tenantId, type, payload, id);
    return id;
  }

  limited(key: string, max: number, windowMs: number): boolean {
    const now = Date.now(); const arr = (this.rate.get(key) ?? []).filter((t) => now - t < windowMs);
    if (arr.length >= max) { this.rate.set(key, arr); return true; }
    arr.push(now); this.rate.set(key, arr);
    if (this.rate.size > 5000) for (const [k, v] of this.rate) if (!v.length || now - v[v.length - 1]! > windowMs) this.rate.delete(k);
    return false;
  }


  /** Principal for a user inside a tenant, built from CURRENT membership/role permissions (revocations take effect immediately). */
  principalOf(tenantId: string, userId: string): Principal | null {
    const m = this.db.get(`SELECT m.*, r.key AS role_key, t.status AS tenant_status FROM memberships m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id JOIN tenants t ON t.id = m.tenant_id WHERE m.tenant_id = ? AND m.user_id = ? AND m.status = 'active'`, [tenantId, userId]);
    const u = this.db.get('SELECT status, is_platform_admin FROM users WHERE id = ?', [userId]);
    if (!m || !u || u.status !== 'active' || m.tenant_status === 'closed' || m.tenant_status === 'suspended') return null;
    const perms = this.db.all('SELECT permission FROM role_permissions WHERE tenant_id = ? AND role_id = ?', [tenantId, m.role_id]).map((r) => r.permission as string);
    return { kind: 'user', userId, tenantId, roleId: m.role_id, roleKey: m.role_key, permissions: new Set(perms), branchId: m.branch_id ?? null, customerId: m.customer_id ?? null, isPlatformAdmin: false, sessionId: null, apiKeyId: null, mfaVerified: true };
  }
  /** In-process call of a route with an explicit principal (used by workflows and AI actions). Same permission checks as HTTP. */
  async inject(principal: Principal, method: string, fullPath: string, body: unknown = {}): Promise<{ status: number; body: any }> {
    const qi = fullPath.indexOf('?'); const path = qi < 0 ? fullPath : fullPath.slice(0, qi); const search = new URLSearchParams(qi < 0 ? '' : fullPath.slice(qi + 1));
    for (const r of this.routes) {
      const m = r.re.exec(path); if (!m || r.method !== method) continue;
      if (r.auth === 'none' || r.auth === 'platform') throw forbidden('Not callable internally');
      if (principal.roleKey === 'customer_portal' && !r.allowPortal) throw forbidden('Portal users may only use portal endpoints');
      if (r.perm) { const ps = Array.isArray(r.perm) ? r.perm : [r.perm]; if (!ps.some((x) => principal.permissions.has(x))) throw forbidden(`Missing permission ${ps.join(' or ')}`); }
      const c: Ctx = { app: this, db: this.db, method, path, query: search, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)])), body, raw: null, headers: {}, ip: 'internal', principal, setCookie: [], responseHeaders: {} };
      const res = (await r.handler(c)) as any; const isReply = res && typeof res === 'object' && ('raw' in res || 'body' in res) && !('data' in res);
      return { status: isReply ? (res.status ?? 200) : 200, body: isReply ? res.body : res };
    }
    throw notFound('No such endpoint');
  }

  authenticate(c: Ctx): Principal | null {
    const h = c.headers.authorization;
    const cookie = /(?:^|;\s*)sb_session=([^;]+)/.exec(c.headers.cookie ?? '')?.[1];
    const bearer = h && /^Bearer\s+(.+)$/i.exec(h)?.[1];
    const tok = bearer || cookie;
    if (!tok) return null;
    const hash = sha256(tok);
    if (tok.startsWith('sbk_')) {
      const k = this.db.get('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL', [hash]);
      if (!k || (k.expires_at && k.expires_at < nowIso())) return null;
      const t = this.db.get('SELECT status FROM tenants WHERE id = ?', [k.tenant_id]);
      if (!t || t.status === 'suspended' || t.status === 'closed') return null;
      this.db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [nowIso(), k.id]);
      return { kind: 'api_key', userId: null, tenantId: k.tenant_id, roleId: '', roleKey: 'api_key', permissions: new Set(String(k.scopes).split(',').filter(Boolean)), branchId: null, customerId: null, isPlatformAdmin: false, sessionId: null, apiKeyId: k.id, mfaVerified: true };
    }
    const s = this.db.get('SELECT * FROM sessions WHERE token_hash = ? AND revoked_at IS NULL', [hash]);
    if (!s || s.expires_at < nowIso()) return null;
    const u = this.db.get('SELECT * FROM users WHERE id = ?', [s.user_id]);
    if (!u || u.status !== 'active') return null;
    // idle timeout: platform-owner sessions 30 min (fixed); tenant sessions use the workspace setting, else SITEBID_IDLE_MINUTES (default 480)
    let idleMin = u.is_platform_admin ? Number(process.env.SITEBID_OWNER_IDLE_MINUTES ?? 30) : Number(process.env.SITEBID_IDLE_MINUTES ?? 480);
    if (!u.is_platform_admin && s.tenant_id) { const t = this.db.get('SELECT idle_timeout_minutes AS m FROM tenants WHERE id = ?', [s.tenant_id]); if (t?.m) idleMin = Number(t.m); }
    if (s.last_seen_at && Date.now() - Date.parse(s.last_seen_at) > idleMin * 60_000) { this.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', [nowIso(), s.id]); return null; }
    this.db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', [nowIso(), s.id]);
    let p: Principal = { kind: 'user', userId: u.id, tenantId: s.tenant_id ?? '', roleId: '', roleKey: '', permissions: new Set(), branchId: null, customerId: null, isPlatformAdmin: !!u.is_platform_admin, sessionId: s.id, apiKeyId: null, mfaVerified: !!s.mfa_verified, mfaEnabled: !!u.mfa_enabled };
    if (s.tenant_id) {
      const m = this.db.get(`SELECT m.*, r.key AS role_key, t.status AS tenant_status FROM memberships m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id JOIN tenants t ON t.id = m.tenant_id WHERE m.tenant_id = ? AND m.user_id = ? AND m.status = 'active'`, [s.tenant_id, u.id]);
      if (!m || m.tenant_status === 'closed') return { ...p, tenantId: '' };
      const perms = this.db.all('SELECT permission FROM role_permissions WHERE tenant_id = ? AND role_id = ?', [s.tenant_id, m.role_id]).map((r) => r.permission as string);
      p = { ...p, roleId: m.role_id, roleKey: m.role_key, permissions: new Set(perms), branchId: m.branch_id ?? null, customerId: m.customer_id ?? null };
      if (m.tenant_status === 'suspended') p.permissions = new Set(perms.filter((x) => x.endsWith(':read') || x === 'data:export')); // suspended accounts: read/export only
      if (u.mfa_enabled && !s.mfa_verified) p.permissions = new Set();
    }
    return p;
  }

  private maint: { at: number; on: boolean; msg: string } = { at: 0, on: false, msg: '' };
  private readMaint() { if (Date.now() - this.maint.at > 3000) { try { const r = this.db.get(`SELECT value FROM platform_settings WHERE key = 'maintenance'`); const v = r ? JSON.parse(r.value) : null; this.maint = { at: Date.now(), on: !!v?.on, msg: String(v?.message ?? '') }; } catch { this.maint = { at: Date.now(), on: false, msg: '' }; } } return this.maint; }
  private ring: { s: number; ms: number }[] = []; private startedAt = Date.now(); private totals = { requests: 0, s2xx: 0, s4xx: 0, s5xx: 0 };
  record(status: number, ms: number) { this.totals.requests++; if (status >= 500) this.totals.s5xx++; else if (status >= 400) this.totals.s4xx++; else this.totals.s2xx++; this.ring.push({ s: status, ms }); if (this.ring.length > 1000) this.ring.shift(); }
  /** In-memory API metrics for this process only. */
  metrics() { const ms = this.ring.map((r) => r.ms).sort((a, b) => a - b); const q = (p: number) => ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]! : null; return { since: new Date(this.startedAt).toISOString(), ...this.totals, window: ms.length, p50_ms: q(0.5), p95_ms: q(0.95), p99_ms: q(0.99) }; }
  maintenance(): boolean { return this.readMaint().on; }
  maintenanceMessage(): string { return this.readMaint().msg || 'The service is undergoing maintenance. Please try again shortly.'; }
  invalidateMaintenanceCache() { this.maint.at = 0; }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const url = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';
    const peer = (req.socket.remoteAddress ?? '').replace('::ffff:', '');
    // Behind a reverse proxy the peer is the proxy. SITEBID_TRUST_PROXY=N trusts exactly N proxy hops: the client address is then the Nth entry from the RIGHT of
    // X-Forwarded-For (entries to its left are client-supplied and ignored). With the default 0 the header is never read, so it cannot be spoofed.
    const hops = Number(process.env.SITEBID_TRUST_PROXY ?? 0); const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim().replace('::ffff:', '')).filter(Boolean);
    const ip = hops > 0 && xff.length >= hops ? xff[xff.length - hops]! : peer;
    const out: Record<string, string> = {
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      ...(this.production ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}), 'Cache-Control': 'no-store',
    };
    const send = (status: number, body: unknown, extra: Record<string, string | string[]> = {}, contentType = 'application/json; charset=utf-8') => {
      const payload = Buffer.isBuffer(body) ? body : typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
      res.writeHead(status, { ...out, 'Content-Type': contentType, 'Content-Length': payload.length, ...extra } as any);
      res.end(payload);
    };
    try {
      let matched: Route | undefined; let params: Record<string, string> = {}; let pathMatched = false;
      for (const r of this.routes) {
        const m = r.re.exec(url.pathname); if (!m) continue; pathMatched = true;
        if (r.method !== method) continue;
        matched = r; params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
        break;
      }
      if (!matched) { if (pathMatched) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed'); throw new HttpError(404, 'NOT_FOUND', 'No such endpoint'); }
      // body
      const chunks: Buffer[] = []; let size = 0; const max = matched.rawBody ? 25_000_000 : 1_000_000;
      for await (const ch of req) { size += (ch as Buffer).length; if (size > max) throw new HttpError(413, 'TOO_LARGE', 'Request body too large'); chunks.push(ch as Buffer); }
      const raw = Buffer.concat(chunks);
      let body: any = undefined;
      if (!matched.rawBody && raw.length) {
        try { body = JSON.parse(raw.toString('utf8')); } catch { throw bad('Body must be valid JSON'); }
      }
      const c: Ctx = { app: this, db: this.db, method, path: url.pathname, query: url.searchParams, params, body: body ?? {}, raw: matched.rawBody ? raw : null, headers: req.headers, ip, principal: null, setCookie: [], responseHeaders: {} };
      if (matched.rate && this.limited(`${matched.rate}:${ip}`, matched.rate === 'login' ? Number(process.env.SITEBID_RATE_LOGIN_IP ?? 10) : 60, 60_000)) throw new HttpError(429, 'RATE_LIMITED', 'Too many requests, slow down');
      if (matched.auth !== 'none') {
        c.principal = this.authenticate(c);
        if (!c.principal) throw unauth();
        if (this.limited(`api:${c.principal.apiKeyId ?? c.principal.userId}`, Number(process.env.SITEBID_API_RATE ?? 1200), 60_000)) throw new HttpError(429, 'RATE_LIMITED', 'Rate limit exceeded');
        if (matched.auth === 'tenant' && !c.principal.tenantId) throw new HttpError(409, 'NO_TENANT', 'Select a workspace first (POST /api/v1/auth/switch-tenant)');
        if (matched.auth === 'tenant' && c.principal.roleKey === 'customer_portal' && !matched.allowPortal) throw forbidden('Portal users may only use /api/v1/portal endpoints');
        if (matched.auth === 'platform' && !c.principal.isPlatformAdmin) throw forbidden('Platform administrators only');
        // owner accounts must use MFA: every platform route is closed until MFA is enrolled AND verified in this session
        if (matched.auth === 'platform' && (c.principal.kind !== 'user' || !c.principal.mfaEnabled || !c.principal.mfaVerified)) throw new HttpError(403, 'OWNER_MFA_REQUIRED', 'Platform administrator accounts must enable MFA and sign in with a one-time code');
        if (this.maintenance() && !c.principal.isPlatformAdmin && !/^\/api\/v1\/(auth\/(me|logout)|health|ready)/.test(url.pathname)) throw new HttpError(503, 'MAINTENANCE', this.maintenanceMessage());
        // CSRF for cookie sessions: SameSite=Strict + required header + same-origin Origin
        const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(method);
        if (unsafe && c.principal.kind === 'user' && !/^Bearer\s/i.test(String(req.headers.authorization ?? ''))) {
          if (req.headers['x-sb-csrf'] !== '1') throw forbidden('Missing CSRF header');
          const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw forbidden('Cross-origin request refused');
        }
        if (matched.perm) { const ps = Array.isArray(matched.perm) ? matched.perm : [matched.perm]; if (!ps.some((p) => c.principal!.permissions.has(p))) throw forbidden(`Missing permission ${ps.join(' or ')}`); }
      }
      const result = (await matched.handler(c)) as Reply | unknown;
      const r = result as Reply;
      const isReply = r && typeof r === 'object' && ('raw' in r || 'body' in r) && (typeof (r as any).status === 'number' || (r as any).status === undefined) && !('data' in (r as any));
      const extra: Record<string, string | string[]> = { ...(isReply ? r.headers : {}), ...c.responseHeaders };
      if (c.setCookie.length) extra['Set-Cookie'] = c.setCookie;
      if (isReply && r.raw !== undefined) send(r.status ?? 200, r.raw, extra, r.contentType ?? 'application/octet-stream');
      else send(isReply ? (r.status ?? 200) : 200, isReply ? (r.body ?? {}) : result ?? {}, extra);
    } catch (e) {
      if (e instanceof HttpError) { send(e.status, { error: { code: e.code, message: e.message, details: e.details } }, e.status === 413 ? { Connection: 'close' } : {}); if (e.status === 413) req.destroy(); }
      else {
        const msg = (e as Error).message ?? '';
        let status = 500, code = 'INTERNAL', message = 'Internal error';
        const pgc = (e as { code?: string }).code;
        if (/FOREIGN KEY constraint failed/.test(msg) || pgc === '23503') { status = 422; code = 'BAD_REFERENCE'; message = 'A referenced record does not exist in this workspace.'; }
        else if (/UNIQUE constraint failed/.test(msg) || pgc === '23505') { status = 409; code = 'DUPLICATE'; message = 'A record with the same unique value already exists.'; }
        else if (/CHECK constraint failed|NOT NULL constraint failed/.test(msg) || pgc === '23514' || pgc === '23502') { status = 422; code = 'VALIDATION'; message = 'Value rejected by a database constraint.'; }
        else if (/append-only|immutable/.test(msg)) { status = 409; code = 'IMMUTABLE'; message = 'This record is immutable.'; }
        else console.error('[error]', method, url.pathname, msg, process.env.SITEBID_DEBUG_SQL ? (e as { sql?: string }).sql ?? '' : '');
        send(status, { error: { code, message } });
      }
    } finally {
      this.record(res.statusCode, Date.now() - started);
      if (process.env.SITEBID_ACCESS_LOG) console.log(JSON.stringify({ t: nowIso(), m: method, p: url.pathname, ms: Date.now() - started }));
    }
  }
}
