import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Db } from './db.ts';
import { buildApp } from './app.ts';
import './modules/index.ts';
import { processQueue } from './modules/automation.ts';

const here = dirname(fileURLToPath(import.meta.url));
const production = process.env.NODE_ENV === 'production';
const dataDir = resolve(process.env.SITEBID_DATA_DIR ?? join(process.cwd(), 'data')); process.env.SITEBID_DATA_DIR = dataDir; mkdirSync(dataDir, { recursive: true, mode: 0o700 });
if (production && !process.env.SITEBID_ENC_KEY) { console.error('Refusing to start: SITEBID_ENC_KEY must be set in production (see .env.example).'); process.exit(1); }
const dbTarget = process.env.DATABASE_URL ?? process.env.SITEBID_DB ?? join(dataDir, 'sitebid.db');
const dbPath = /^postgres(ql)?:/.test(dbTarget) ? dbTarget.replace(/\/\/[^@/]*@/, '//***@') : dbTarget; // never log credentials
const db = new Db(dbTarget); const ran = db.migrate(); if (ran.length) console.log(JSON.stringify({ level: 'info', msg: 'migrations applied', ran }));
const app = buildApp(db, { production });
const webDir = resolve(process.env.SITEBID_WEB_DIR ?? join(here, '..', '..', 'web', 'dist'));
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; manifest-src 'self'; worker-src 'self'", 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)', ...(production ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}) };
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname.startsWith('/api/')) { void app.handle(req, res); return; }
  if (!['GET', 'HEAD'].includes(req.method ?? '')) { res.writeHead(405).end(); return; }
  let rel = ''; try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
  let file = normalize(join(webDir, rel)); if (!(file + sep).startsWith(webDir + sep)) { res.writeHead(403).end(); return; }
  if (!existsSync(file) || !statSync(file).isFile()) file = join(webDir, 'index.html');
  if (!existsSync(file)) { res.writeHead(503, { 'Content-Type': 'text/plain' }).end('Web app not built. Run: npm run build:web'); return; }
  const base = file.slice(webDir.length + 1); const immutable = /\.[0-9a-f]{8,}\./.test(base);
  res.writeHead(200, { ...SEC, 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', ...(base === 'sw.js' ? { 'Service-Worker-Allowed': '/' } : {}) }); res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
});
const port = Number(process.env.PORT ?? 8080), host = process.env.HOST ?? '127.0.0.1';
server.listen(port, host, () => console.log(JSON.stringify({ level: 'info', msg: 'listening', url: `http://${host}:${port}`, db: dbPath, production })));
// background worker: queued workflow executions and webhook retries. Domain scans are triggered via POST /api/v1/system/tick (call it from cron).
if (process.env.SITEBID_WORKER !== '0') setInterval(() => { processQueue(app).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'worker', error: String(e) }))); }, Number(process.env.SITEBID_WORKER_INTERVAL_MS ?? 15000)).unref();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { server.close(() => { db.close(); process.exit(0); }); });
