// Measured performance on THIS machine against a real server and database (SQLite file or real PostgreSQL), with a seeded large tenant.
// Usage: node scripts/perf31.mjs [sqlite|pg] ; pg needs SITEBID_TEST_PG=postgres://user:pw@host:port/db (a throwaway database). Numbers are local, single-box, not a capacity claim.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const mode = process.argv[2] ?? 'sqlite'; const N_CUST = Number(process.env.PERF_CUSTOMERS ?? 10000), N_INV = Number(process.env.PERF_INVOICES ?? 30000);
const data = mkdtempSync(join(tmpdir(), 'sb-perf31-')); const port = 19100 + Math.floor(Math.random() * 300); const base = `http://127.0.0.1:${port}`;
const schema = 'perf31_' + Date.now(); const target = mode === 'pg' ? `${process.env.SITEBID_TEST_PG}${process.env.SITEBID_TEST_PG.includes('?') ? '&' : '?'}schema=${schema}` : join(data, 'sitebid.db');
const { Db } = await import(join(process.cwd(), 'apps/api/src/db.ts')); const { uuid } = await import(join(process.cwd(), 'apps/api/src/util.ts'));
const pre = new Db(mode === 'pg' ? target + '&drop=1' : target); pre.migrate(); pre.close?.();
const srv = spawn('node', ['apps/api/src/server.ts'], { env: { ...process.env, PORT: String(port), SITEBID_DATA_DIR: data, SITEBID_WORKER: '0', ...(mode === 'pg' ? { DATABASE_URL: target } : { SITEBID_DB: target }) }, stdio: ['ignore', 'pipe', 'inherit'] });
srv.stdout.on('data', (d) => { if (process.env.PERF_LOG) process.stderr.write(String(d)); });
await new Promise((res, rej) => { srv.on('exit', (c) => rej(new Error('server exited ' + c))); srv.stdout.on('data', (d) => String(d).includes('listening') && res()); });
srv.on('exit', (c, s) => console.error('SERVER EXIT', c, s));
let cookie = ''; const H = () => ({ 'Content-Type': 'application/json', 'X-SB-CSRF': '1', cookie });
const call = async (m, p, b) => { const r = await fetch(base + '/api/v1' + p, { method: m, headers: H(), body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.getSetCookie?.() ?? []; if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; '); const j = await r.json().catch(() => null); return { status: r.status, json: j }; };
const PW = 'Correct-Horse-Battery-9'; await call('POST', '/auth/register', { email: 'perf@perf.test', password: PW, name: 'Perf', company: 'Perf Co', country: 'US', currency: 'USD' }); await call('POST', '/auth/login', { email: 'perf@perf.test', password: PW });
console.error('registered');
const me = (await call('GET', '/auth/me')).json; const tid = me.tenant.id;
// ---- bulk seed through a second connection (same database) ----
const db = new Db(mode === 'pg' ? target : target); const now = new Date(); const iso = (d) => d.toISOString(); const t0 = Date.now();
const custIds = []; const names = ['Harbor', 'Maple', 'Summit', 'Bridge', 'Cedar', 'Lakeside', 'Granite', 'Orchard']; 
db.tx(() => { for (let i = 0; i < N_CUST; i++) { const id = uuid(); custIds.push(id); db.run('INSERT INTO customers (id,tenant_id,created_at,updated_at,name,type,status,segment) VALUES (?,?,?,?,?,?,?,?)', [id, tid, iso(now), iso(now), `${names[i % 8]} ${i} Holdings`, 'company', 'active', ['retail', 'industrial', 'hoa', 'office'][i % 4]]); } });
const invIds = []; db.tx(() => { for (let i = 0; i < N_INV; i++) { const id = uuid(); invIds.push(id); const d = new Date(now.getTime() - (i % 700) * 86400000); const total = 100000 + (i % 50) * 7300; const st = ['paid', 'sent', 'partial', 'overdue'][i % 4]; db.run('INSERT INTO invoices (id,tenant_id,created_at,updated_at,number,customer_id,status,issue_date,due_date,subtotal,tax,total,currency) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', [id, tid, iso(d), iso(d), `PF-${i}`, custIds[i % N_CUST], st, iso(d).slice(0, 10), iso(new Date(d.getTime() + 30 * 86400000)).slice(0, 10), total, 0, total, 'USD']); } });
db.tx(() => { for (let i = 0; i < N_INV; i += 2) { const d = new Date(now.getTime() - (i % 700) * 86400000); db.run('INSERT INTO payments (id,tenant_id,created_at,updated_at,invoice_id,amount,method,received_on,is_test) VALUES (?,?,?,?,?,?,?,?,?)', [uuid(), tid, iso(d), iso(d), invIds[i], 50000, 'bank', iso(d).slice(0, 10), 0]); } });
console.error('seeded');
const seedMs = Date.now() - t0; db.close?.();
await call('GET', '/auth/me').catch(() => call('GET', '/auth/me')); // seeding can outlast the server's 5 s keep-alive: retry once on a stale pooled socket
const pct = (a, p) => a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];
const bench = async (name, path, n = 40) => { const ts = []; let err = 0; for (let i = 0; i < n; i++) { const t = performance.now(); const r = await fetch(base + '/api/v1' + path, { headers: H(), signal: AbortSignal.timeout(15000) }).catch((e) => { console.error('FETCH FAIL', name, i, String(e.cause ?? e)); throw e; }); await r.arrayBuffer(); if (i === 0) console.error('first ok', name, Math.round(performance.now() - t), 'ms'); ts.push(performance.now() - t); if (r.status !== 200) err++; } return { name, n, p50_ms: +pct(ts, 0.5).toFixed(1), p95_ms: +pct(ts, 0.95).toFixed(1), max_ms: +Math.max(...ts).toFixed(1), errors: err }; };
const rows = [];
for (const [n, p] of [['GET /customers?limit=50', '/customers?limit=50'], ['GET /customers?limit=50&offset=9000 (deep page)', '/customers?limit=50&offset=9000'], ['GET /customers?q=harbor (text search)', '/customers?q=harbor&limit=50'], ['GET /invoices?limit=50', '/invoices?limit=50'], ['GET /invoices?status=overdue&limit=50', '/invoices?status=overdue&limit=50'], ['GET /analytics/financial?range=12m', '/analytics/financial?range=12m'], ['GET /analytics/customers?range=12m', '/analytics/customers?range=12m'], ['GET /analytics/sales?range=12m', '/analytics/sales?range=12m'], ['GET /search?q=harbor', '/search?q=harbor']]) rows.push(await bench(n, p, n.includes('analytics') ? 20 : 40));
// ---- concurrent users: C clients, each issuing R mixed requests ----
const conc = async (C, R) => { const paths = ['/customers?limit=50', '/invoices?limit=50', '/analytics/financial?range=90d', '/customers?q=maple&limit=50']; const ts = []; let err = 0; const t = performance.now(); await Promise.all(Array.from({ length: C }, async (_, c) => { for (let i = 0; i < R; i++) { const s = performance.now(); const r = await fetch(base + '/api/v1' + paths[(c + i) % paths.length], { headers: H() }); await r.arrayBuffer(); ts.push(performance.now() - s); if (r.status !== 200) err++; } })); const wall = (performance.now() - t) / 1000; return { clients: C, requests: C * R, throughput_rps: +(C * R / wall).toFixed(0), p50_ms: +pct(ts, 0.5).toFixed(1), p95_ms: +pct(ts, 0.95).toFixed(1), errors: err }; };
console.log(`\n== ${mode.toUpperCase()} == seeded ${N_CUST} customers, ${N_INV} invoices, ${N_INV / 2} payments in ${(seedMs / 1000).toFixed(1)} s`); console.table(rows);
const concRows = []; for (const C of (process.env.PERF_CLIENTS ?? '1,10,25,50').split(',').map(Number)) { concRows.push(await conc(C, 20)); } console.table(concRows);
const m = (await call('GET', '/health')).json; srv.kill(); if (mode === 'pg') { const d = new Db(target.replace(/&?schema=[^&]*/, '') + `${target.includes('?') && !/\?$/.test(target.replace(/&?schema=[^&]*/, '')) ? '&' : '?'}schema=${schema}&drop=1`); d.close?.(); }
process.exit(0);
