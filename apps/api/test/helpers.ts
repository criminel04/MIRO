import { Db } from '../src/db.ts';
import { buildApp, serve } from '../src/app.ts';
import type { App } from '../src/core.ts';
import type { Server } from 'node:http';
import '../src/modules/index.ts';

process.env.SITEBID_DEV_EXPOSE_TOKENS = '1';
process.env.SITEBID_RATE_LOGIN_IP = process.env.SITEBID_RATE_LOGIN_IP ?? '1000'; // per-IP login throttle is exercised explicitly in the rate-limit test
/** SITEBID_TEST_PG=postgres://user:pw@host:port/db runs the suite against a real PostgreSQL (one throw-away schema per harness); default is in-memory SQLite. */
export function testDbTarget(): string { const u = process.env.SITEBID_TEST_PG; if (!u) return ':memory:'; const sep = u.includes('?') ? '&' : '?'; return `${u}${sep}schema=t_${Math.random().toString(36).slice(2, 10)}&drop=1`; }
export interface Harness { app: App; db: Db; base: string; close: () => Promise<void>; }
export async function startHarness(): Promise<Harness> {
  const db = new Db(testDbTarget()); db.migrate();
  const app = buildApp(db);
  const { server, port } = await serve(app);
  return { app, db, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { (server as Server).close(() => { db.close(); r(); }); (server as Server).closeAllConnections?.(); }) };
}
export class Client {
  base: string; token: string | null = null; cookie: string | null = null;
  constructor(base: string) { this.base = base; }
  async call(method: string, path: string, body?: unknown, opts: { raw?: boolean; headers?: Record<string, string>; noAuth?: boolean; rawBody?: Buffer; } = {}): Promise<{ status: number; json: any; headers: Headers; buf?: Buffer }> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (!opts.rawBody) headers['Content-Type'] = 'application/json';
    if (this.token && !opts.noAuth) headers['Authorization'] = `Bearer ${this.token}`;
    const res = await fetch(this.base + path, { method, headers, body: (opts.rawBody as unknown as BodyInit | undefined) ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const buf = Buffer.from(await res.arrayBuffer()); let json: any = null;
    try { json = JSON.parse(buf.toString('utf8')); } catch { /* not json */ }
    return { status: res.status, json, headers: res.headers, buf };
  }
  get(p: string) { return this.call('GET', p); }
  post(p: string, b?: unknown) { return this.call('POST', p, b ?? {}); }
  patch(p: string, b: unknown) { return this.call('PATCH', p, b); }
  del(p: string) { return this.call('DELETE', p); }
  async login(email: string, password: string, extra: Record<string, unknown> = {}) { const r = await this.call('POST', '/api/v1/auth/login', { email, password, ...extra }, { noAuth: true }); if (r.status === 200) this.token = r.json.token; return r; }
}
export const PW = 'Str0ngPassw0rd!';
export async function registerTenant(h: Harness, company: string, email: string): Promise<Client> {
  const c = new Client(h.base);
  const r = await c.call('POST', '/api/v1/auth/register', { company, name: company + ' Owner', email, password: PW }, { noAuth: true });
  if (r.status !== 201) throw new Error('register failed ' + JSON.stringify(r.json));
  const l = await c.login(email, PW); if (l.status !== 200) throw new Error('login failed ' + JSON.stringify(l.json));
  return c;
}

/** Makes a registered user a platform owner the way production does it: flag set on the server side (seed CLI), MFA enrolled, session verified with a TOTP code. */
export async function makePlatformOwner(h: Harness, email: string, c: Client): Promise<{ secret: string; client: Client }> {
  const { totp } = await import('../src/crypto.ts');
  h.db.run('UPDATE users SET is_platform_admin = 1 WHERE email = ?', [email]);
  const st = await c.post('/api/v1/auth/mfa/setup'); const en = await c.post('/api/v1/auth/mfa/enable', { code: totp(st.json.secret) }); if (en.status !== 200) throw new Error('mfa enable failed ' + JSON.stringify(en.json));
  const fresh = new Client(h.base); const l = await fresh.login(email, PW, { totp: totp(st.json.secret) }); if (l.status !== 200) throw new Error('owner login failed ' + JSON.stringify(l.json));
  return { secret: st.json.secret, client: fresh };
}
