/**
 * Minimal PostgreSQL frontend/backend protocol v3 client (node:net only).
 *
 * WHY THIS EXISTS: the build environment had no network package access, so a maintained driver (`pg`, `postgres`) could not be
 * installed. This client implements only what SITEBID PRO needs: startup, cleartext/MD5/SCRAM-SHA-256 authentication, the extended
 * query protocol with text parameters, and simple multi-statement queries. It has NO TLS support, NO pooling, NO COPY, NO
 * LISTEN/NOTIFY, NO cancellation. Use a maintained driver (with pooling and TLS) for real production use; see docs/POSTGRES.md.
 */
import net from 'node:net';
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';

export interface PgConfig { host: string; port: number; user: string; password?: string; database: string; connectTimeoutMs?: number; }
export interface PgResult { rows: Record<string, any>[]; rowCount: number; command: string; }
export class PgError extends Error { code: string; detail?: string; constraint?: string; table?: string; fields: Record<string, string>; constructor(f: Record<string, string>) { super(f.M ?? 'postgres error'); this.name = 'PgError'; this.code = f.C ?? ''; this.detail = f.D; this.constraint = f.n; this.table = f.t; this.fields = f; } }

export function parseUrl(url: string): PgConfig {
  const u = new URL(url); if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error('not a postgres URL');
  return { host: u.hostname || '127.0.0.1', port: Number(u.port || 5432), user: decodeURIComponent(u.username || 'postgres'), password: u.password ? decodeURIComponent(u.password) : undefined, database: decodeURIComponent(u.pathname.replace(/^\//, '') || u.username) };
}

const i32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = (n: number) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const cstr = (s: string) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const msg = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type, 'latin1'), i32(body.length + 4), body]); };

function decode(oid: number, s: string): any {
  switch (oid) {
    case 16: return s === 't' ? 1 : 0;                  // bool -> 1/0 (schema stores booleans as INTEGER; keeps SQLite parity)
    case 20: case 21: case 23: case 26: return Number(s); // int8/int2/int4/oid (values here never exceed 2^53)
    case 700: case 701: case 1700: return Number(s);      // float4/float8/numeric
    case 17: return Buffer.from(s.slice(2), 'hex');       // bytea (hex format)
    default: return s;
  }
}
const enc = (v: unknown): Buffer | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return Buffer.from(v ? '1' : '0');
  if (typeof v === 'bigint' || typeof v === 'number') return Buffer.from(String(v));
  if (v instanceof Uint8Array) return Buffer.from('\\x' + Buffer.from(v).toString('hex'));
  return Buffer.from(String(v), 'utf8');
};

interface Pending { resolve: (r: PgResult[]) => void; reject: (e: Error) => void; results: PgResult[]; cur: PgResult; cols: { name: string; oid: number }[]; error?: PgError; }

export class PgClient {
  private sock!: net.Socket; private buf = Buffer.alloc(0); private ready = false; private q: Pending[] = [];
  private authResolve?: () => void; private authReject?: (e: Error) => void; private scram?: { nonce: string; first: string; salted?: Buffer; auth?: string };
  params: Record<string, string> = {};
  private cfg: PgConfig;
  constructor(cfg: PgConfig) { this.cfg = cfg; }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.authResolve = resolve; this.authReject = reject;
      const t = setTimeout(() => { reject(new Error('postgres connect timeout')); this.sock?.destroy(); }, this.cfg.connectTimeoutMs ?? 10000);
      this.sock = net.connect({ host: this.cfg.host, port: this.cfg.port });
      this.sock.setNoDelay(true);
      this.sock.on('connect', () => { const body = Buffer.concat([i32(196608), cstr('user'), cstr(this.cfg.user), cstr('database'), cstr(this.cfg.database), cstr('client_encoding'), cstr('UTF8'), cstr('application_name'), cstr('sitebid'), Buffer.from([0])]); this.sock.write(Buffer.concat([i32(body.length + 4), body])); });
      this.sock.on('data', (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); try { this.drain(); } catch (e) { this.fail(e as Error); } });
      this.sock.on('error', (e) => { clearTimeout(t); this.fail(e); });
      this.sock.on('close', () => { clearTimeout(t); this.fail(new Error('postgres connection closed')); });
      const done = this.authResolve; this.authResolve = () => { clearTimeout(t); done(); };
    });
  }
  private fail(e: Error) { this.authReject?.(e); this.authReject = undefined; this.authResolve = undefined; const q = this.q; this.q = []; for (const p of q) p.reject(e); this.ready = false; }

  private drain() {
    for (;;) {
      if (this.buf.length < 5) return; const len = this.buf.readInt32BE(1); if (this.buf.length < len + 1) return;
      const type = String.fromCharCode(this.buf[0]!); const body = this.buf.subarray(5, len + 1); this.buf = this.buf.subarray(len + 1); this.handle(type, body);
    }
  }
  private fields(b: Buffer) { const o: Record<string, string> = {}; let i = 0; while (i < b.length && b[i] !== 0) { const k = String.fromCharCode(b[i]!); i++; const e = b.indexOf(0, i); o[k] = b.toString('utf8', i, e); i = e + 1; } return o; }

  private handle(type: string, b: Buffer) {
    const p = this.q[0];
    switch (type) {
      case 'R': return this.auth(b);
      case 'S': { const k = b.toString('utf8', 0, b.indexOf(0)); this.params[k] = b.toString('utf8', b.indexOf(0) + 1, b.length - 1); return; }
      case 'K': case 'N': case 'A': case '1': case '2': case '3': case 'n': case 's': return;
      case 'Z': this.ready = true; if (this.authResolve) { const r = this.authResolve; this.authResolve = undefined; this.authReject = undefined; r(); return; } if (p) { this.q.shift(); if (p.error) p.reject(p.error); else p.resolve(p.results); } return;
      case 'E': { const f = this.fields(b); if (this.authReject) { this.authReject(new PgError(f)); this.authReject = undefined; return; } if (p) p.error = p.error ?? new PgError(f); return; }
      case 'T': { if (!p) return; const n = b.readInt16BE(0); let i = 2; p.cols = []; for (let c = 0; c < n; c++) { const e = b.indexOf(0, i); const name = b.toString('utf8', i, e); i = e + 1; const oid = b.readInt32BE(i + 6); i += 18; p.cols.push({ name, oid }); } return; }
      case 'D': { if (!p) return; const n = b.readInt16BE(0); let i = 2; const row: Record<string, any> = {}; for (let c = 0; c < n; c++) { const l = b.readInt32BE(i); i += 4; if (l < 0) row[p.cols[c]!.name] = null; else { row[p.cols[c]!.name] = decode(p.cols[c]!.oid, b.toString('utf8', i, i + l)); i += l; } } p.cur.rows.push(row); return; }
      case 'C': { if (!p) return; const tag = b.toString('utf8', 0, b.length - 1); const parts = tag.split(' '); p.cur.command = parts[0]!; const n = Number(parts[parts.length - 1]); p.cur.rowCount = Number.isFinite(n) ? n : p.cur.rows.length; p.results.push(p.cur); p.cur = { rows: [], rowCount: 0, command: '' }; p.cols = []; return; }
      case 'I': { if (!p) return; p.results.push(p.cur); p.cur = { rows: [], rowCount: 0, command: '' }; return; }
      default: return;
    }
  }

  private auth(b: Buffer) {
    const code = b.readInt32BE(0);
    if (code === 0) return;
    if (code === 3) { this.sock.write(msg('p', cstr(this.cfg.password ?? ''))); return; }
    if (code === 5) { const salt = b.subarray(4, 8); const md5 = (x: Buffer | string) => createHash('md5').update(x).digest('hex'); this.sock.write(msg('p', cstr('md5' + md5(Buffer.concat([Buffer.from(md5(this.cfg.password + this.cfg.user)), salt]))))); return; }
    if (code === 10) { const nonce = randomBytes(18).toString('base64'); const first = `n=,r=${nonce}`; this.scram = { nonce, first }; const init = Buffer.from('n,,' + first); this.sock.write(msg('p', cstr('SCRAM-SHA-256'), i32(init.length), init)); return; }
    if (code === 11 && this.scram) {
      const sf = b.subarray(4).toString('utf8'); const kv = Object.fromEntries(sf.split(',').map((x) => [x[0], x.slice(2)])) as Record<string, string>;
      if (!kv.r!.startsWith(this.scram.nonce)) throw new Error('SCRAM: server nonce mismatch');
      const salted = pbkdf2Sync(this.cfg.password ?? '', Buffer.from(kv.s!, 'base64'), Number(kv.i), 32, 'sha256');
      const clientKey = createHmac('sha256', salted).update('Client Key').digest(); const stored = createHash('sha256').update(clientKey).digest();
      const noProof = `c=biws,r=${kv.r}`; const authMsg = `${this.scram.first},${sf},${noProof}`;
      const sig = createHmac('sha256', stored).update(authMsg).digest(); const proof = Buffer.from(clientKey.map((x, i) => x ^ sig[i]!));
      this.scram.salted = salted; this.scram.auth = authMsg; this.sock.write(msg('p', Buffer.from(`${noProof},p=${proof.toString('base64')}`))); return;
    }
    if (code === 12 && this.scram) {
      const v = b.subarray(4).toString('utf8').replace(/^v=/, ''); const serverKey = createHmac('sha256', this.scram.salted!).update('Server Key').digest(); const expect = createHmac('sha256', serverKey).update(this.scram.auth!).digest();
      const got = Buffer.from(v, 'base64'); if (got.length !== expect.length || !timingSafeEqual(got, expect)) throw new Error('SCRAM: server signature mismatch'); return;
    }
    throw new Error('unsupported postgres authentication method ' + code);
  }

  private enqueue(wire: Buffer): Promise<PgResult[]> {
    return new Promise((resolve, reject) => { if (!this.sock || this.sock.destroyed) return reject(new Error('postgres connection closed')); this.q.push({ resolve, reject, results: [], cur: { rows: [], rowCount: 0, command: '' }, cols: [] }); this.sock.write(wire); });
  }
  /** Simple protocol: one or more statements, no parameters. */
  async exec(sql: string): Promise<PgResult[]> { return this.enqueue(msg('Q', cstr(sql))); }
  private ext(sql: string, params: unknown[]): Buffer {
    const ps = params.map(enc); const bind = [cstr(''), cstr(''), i16(0), i16(ps.length), ...ps.map((p) => p === null ? i32(-1) : Buffer.concat([i32(p.length), p])), i16(0)];
    return Buffer.concat([msg('P', cstr(''), cstr(sql), i16(0)), msg('B', ...bind), msg('D', Buffer.from('P'), cstr('')), msg('E', cstr(''), i32(0))]);
  }
  /** Extended protocol with text parameters. If `savepoint` is set, the statement is wrapped in SAVEPOINT/RELEASE in the same round trip so a failing statement does not abort the surrounding transaction (SQLite semantics). */
  async query(sql: string, params: unknown[] = [], savepoint = false): Promise<PgResult> {
    if (!savepoint) { const r = await this.enqueue(Buffer.concat([this.ext(sql, params), msg('S')])); return r[0] ?? { rows: [], rowCount: 0, command: '' }; }
    try { const r = await this.enqueue(Buffer.concat([this.ext('SAVEPOINT sb_stmt', []), this.ext(sql, params), this.ext('RELEASE SAVEPOINT sb_stmt', []), msg('S')])); return r[1] ?? { rows: [], rowCount: 0, command: '' }; }
    catch (e) { if (e instanceof PgError) { try { await this.exec('ROLLBACK TO SAVEPOINT sb_stmt; RELEASE SAVEPOINT sb_stmt'); } catch { /* connection-level failure: surface the original error */ } } throw e; }
  }
  end() { this.sock?.end(); }
}
