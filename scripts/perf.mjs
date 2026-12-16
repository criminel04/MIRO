// Measured (not claimed) performance on the local machine: API latency percentiles on the demo workspace + browser load under throttling.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const pw = require(require.resolve('playwright', { paths: [process.cwd(), process.env.SITEBID_TOOLS ?? '/opt/npm-tools/node_modules'] }));
const data = mkdtempSync(join(tmpdir(), 'sb-perf-')); const port = 18900 + Math.floor(Math.random() * 90); const base = `http://127.0.0.1:${port}`;
const srv = spawn('node', ['apps/api/src/server.ts'], { env: { ...process.env, PORT: String(port), SITEBID_DATA_DIR: data, SITEBID_WORKER: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => srv.stdout.on('data', (d) => String(d).includes('listening') && res()));
let cookie = ''; const H = () => ({ 'Content-Type': 'application/json', 'X-SB-CSRF': '1', cookie });
const call = async (m, p, b) => { const r = await fetch(base + '/api/v1' + p, { method: m, headers: H(), body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.getSetCookie?.() ?? []; if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; '); return { status: r.status, json: await r.json().catch(() => null) }; };
await call('POST', '/auth/register', { company: 'Perf Co', name: 'Perf', email: 'p@perf.test', password: 'Corr3ct-Horse-Battery!' }); await call('POST', '/auth/login', { email: 'p@perf.test', password: 'Corr3ct-Horse-Battery!' });
const d = await call('POST', '/demo/create'); await call('POST', '/auth/switch-tenant', { tenant_id: d.json.tenant_id });
// bulk-load customers/properties to make list/search meaningful
for (let i = 0; i < 600; i++) await call('POST', '/customers', { name: `Bulk Customer ${i} ${i % 7 === 0 ? 'Harbor' : 'Plaza'}`, type: 'company' });
const est = (await call('GET', '/estimates?limit=1')).json.data[0];
const targets = [['GET /customers?limit=50', 'GET', '/customers?limit=50'], ['GET /customers?q=harbor (LIKE scan, 600+ rows)', 'GET', '/customers?q=harbor'], ['GET /search?q=harbor', 'GET', '/search?q=harbor'], ['GET /analytics/dashboard', 'GET', '/analytics/dashboard'], ['POST /estimates/:id/calculate', 'POST', `/estimates/${est.id}/calculate`], ['GET /estimates/:id/explain', 'GET', `/estimates/${est.id}/explain`], ['GET /reports/profitability', 'GET', '/reports/profitability?by=job'], ['GET /sync/pull', 'GET', '/sync/pull']];
const N = 60; const rows = [];
for (const [name, m, p] of targets) { const ts = []; let bad = 0; for (let i = 0; i < N; i++) { const t = performance.now(); const r = await call(m, p, m === 'POST' ? {} : undefined); ts.push(performance.now() - t); if (r.status >= 400) bad++; } ts.sort((a, b) => a - b); rows.push({ name, n: N, p50_ms: +ts[Math.floor(N * 0.5)].toFixed(1), p95_ms: +ts[Math.floor(N * 0.95)].toFixed(1), max_ms: +ts[N - 1].toFixed(1), errors: bad }); }
console.table(rows);
// browser load
const browser = await pw.chromium.launch(); const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); const page = await ctx.newPage();
await page.goto(base); await page.getByRole('button', { name: 'Sign in' }).waitFor(); await page.getByLabel('Email').fill('p@perf.test'); await page.getByLabel('Password').fill('Corr3ct-Horse-Battery!'); await page.getByRole('button', { name: 'Sign in' }).click(); await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
const cdp = await ctx.newCDPSession(page); const profiles = { 'unthrottled (localhost)': null, 'Fast 3G-like (1.6 Mbps, 150 ms RTT)': { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 } };
const loads = [];
for (const [name, prof] of Object.entries(profiles)) { await cdp.send('Network.enable'); await cdp.send('Network.clearBrowserCache'); await cdp.send('Network.emulateNetworkConditions', prof ?? { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); await page.goto('about:blank'); const t = performance.now(); await page.goto(base + '/#/dashboard', { waitUntil: 'load' }); await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 }); const ms = performance.now() - t; const nav = await page.evaluate(() => { const e = performance.getEntriesByType('navigation')[0]; const fcp = performance.getEntriesByName('first-contentful-paint')[0]; const bytes = performance.getEntriesByType('resource').reduce((s, r) => s + (r.transferSize || 0), 0); return { domContentLoaded: Math.round(e.domContentLoadedEventEnd), fcp: fcp ? Math.round(fcp.startTime) : null, transferKB: Math.round(bytes / 1024) }; }); loads.push({ profile: name, to_dashboard_content_ms: Math.round(ms), ...nav }); }
console.table(loads); await browser.close(); srv.kill();
writeFileSync(join(process.argv[2] ?? tmpdir(), 'perf.json'), JSON.stringify({ at: new Date().toISOString(), node: process.version, api: rows, browser: loads, note: 'Single machine, localhost, SQLite in-process, one client. Not a load test.' }, null, 1));
