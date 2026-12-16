// End-to-end browser check (Playwright + Chromium). Starts the real server on a temp database, drives the UI, records console errors.
// Usage: node apps/web/e2e/run.mjs [outDir]
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const pw = require(require.resolve('playwright', { paths: [process.cwd(), process.env.SITEBID_TOOLS ?? '/opt/npm-tools/node_modules'] }));
const out = process.argv[2] ?? join(tmpdir(), 'sb-e2e-shots'); mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), 'sb-e2e-')); const port = 18400 + Math.floor(Math.random() * 400); const base = `http://127.0.0.1:${port}`;
const srv = spawn('node', ['apps/api/src/server.ts'], { env: { ...process.env, PORT: String(port), SITEBID_DATA_DIR: data, SITEBID_WORKER: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server start timeout')), 15000); srv.stdout.on('data', (d) => { if (String(d).includes('listening')) { clearTimeout(t); res(); } }); srv.on('exit', (c) => rej(new Error('server exited ' + c))); });
const results = []; const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const browser = await pw.chromium.launch(); const errors = []; const failed = [];
const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 }); const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); page.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); page.on('response', (r) => { if (r.status() >= 500) failed.push(`${r.status()} ${r.url()}`); });
const shot = (n) => page.screenshot({ path: join(out, n + '.png') });
try {
  await page.goto(base); await page.getByRole('button', { name: 'Create a new company workspace' }).click();
  await page.getByLabel('Company name').fill('E2E Cleaning Co'); await page.getByLabel('Your name').fill('Erin E2E'); await page.getByLabel('Email').fill('erin@e2e.test'); await page.getByLabel('Password').fill('Corr3ct-Horse-Battery!');
  await page.getByRole('button', { name: 'Create workspace' }).click(); await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 8000 }); check('register + sign in lands on dashboard', true); await shot('01-dashboard-empty');
  check('onboarding checklist shown with 10 steps', (await page.locator('.onb li').count()) === 10);
  await page.getByRole('button', { name: 'Load fictional demo workspace' }).click(); await page.getByText('DEMO WORKSPACE').waitFor({ timeout: 30000 }); check('demo workspace loads and is clearly labelled', true);
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(); await page.waitForTimeout(500); await shot('02-dashboard-demo');
  check('dashboard shows recorded revenue stat', (await page.locator('.stat').count()) >= 5);
  // estimates
  await page.goto(base + '/#/estimates'); await page.getByText('DEMO-E-001').first().click(); await page.getByRole('heading', { name: /DEMO-E-001/ }).waitFor();
  await page.getByText('Bid health').waitFor({ timeout: 8000 }); check('estimate shows Bid Advisor with health + advisory-only advice', (await page.getByText('advisory only').count()) > 0); await shot('03-estimate-advisor');
  await page.getByRole('button', { name: 'Show calculation trace' }).click(); await page.getByText('Total estimated job cost').waitFor(); check('calculation trace explains the numbers', true);
  await page.getByRole('tab', { name: 'What-if analysis' }).click(); await page.getByRole('button', { name: 'Run' }).click(); await page.getByText('labor').first().waitFor({ timeout: 5000 }); check('sensitivity analysis runs', true); await shot('04-sensitivity');
  await page.getByRole('tab', { name: 'Scope' }).click(); check('scope lists zone lines', (await page.locator('.tbl tbody tr').count()) >= 2);
  // contract
  await page.goto(base + '/#/contracts'); await page.getByText('DEMO-K-001').click(); await page.getByText('Shared-cost allocation').waitFor({ timeout: 8000 }); await shot('05-contract-allocation'); await page.getByRole('tab', { name: 'Multi-year' }).click(); await page.getByText('Year-by-year margin').waitFor(); await page.waitForTimeout(500); await page.screenshot({ path: join(out, '06-contract-multiyear.png'), fullPage: true }); check('contract profitability + multi-year views render', true);
  // generic resource + search palette
  await page.goto(base + '/#/r/customers'); await page.getByText('Maple Ridge Retail Partners').waitFor(); check('generic resource table lists demo customers', (await page.locator('.tbl tbody tr').count()) === 5);
  await page.keyboard.press('Control+k'); await page.getByPlaceholder(/Search records/).fill('harbor'); await page.waitForTimeout(500); check('command palette finds records', (await page.locator('.palette li').count()) >= 1); await shot('07-palette'); await page.keyboard.press('Escape');
  // finance / dispatch / ai / admin / workflows / integrations
  for (const [path, text, n] of [['/finance', 'Invoices', '08-finance'], ['/dispatch', 'Conflicts on this date', '09-dispatch'], ['/ai', 'Business analyst', '10-ai'], ['/admin', 'Team members', '11-admin'], ['/automation', 'Templates', '12-workflows'], ['/integrations', 'Providers', '13-integrations'], ['/inventory', 'Inventory', '14-inventory'], ['/help', 'Keyboard shortcuts', '15-help']]) { await page.goto(base + '/#' + path); await page.getByText(text).first().waitFor({ timeout: 8000 }); await page.waitForTimeout(250); await shot(n); }
  check('finance/dispatch/AI/admin/workflow/integration/inventory/help screens render', true);
  await page.goto(base + '/#/ai'); await page.getByLabel('Question').fill('Which bids were lost because of price?'); await page.getByRole('button', { name: 'Ask' }).click(); await page.getByText(/cites|source|lost/i).first().waitFor({ timeout: 6000 }); check('AI business analyst answers from records (deterministic)', true);
  await page.getByRole('tab', { name: 'Safety evaluation' }).click(); await page.waitForTimeout(400); await shot('16-ai-safety');
  // theme + collapse
  await page.getByRole('button', { name: 'Toggle theme' }).click(); await page.goto(base + '/#/dashboard'); await page.waitForTimeout(400); await shot('17-dark'); check('dark theme applies', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await page.getByRole('button', { name: /Collapse sidebar/ }).click(); await page.waitForTimeout(250); check('sidebar collapses', (await page.locator('.shell.collapsed').count()) === 1); await page.getByRole('button', { name: /Expand sidebar/ }).click();
  // mobile + offline field flow
  await page.setViewportSize({ width: 390, height: 800 }); await page.goto(base + '/#/field'); await page.getByText('My jobs').waitFor(); await page.waitForTimeout(600); await shot('18-field-mobile');
  check('mobile bottom navigation visible', await page.locator('.bottom').isVisible());
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2); check('no horizontal page scroll at 390px', !overflow);
  const hasJob = (await page.locator('.field .card').count()) > 0; check('field view lists assigned jobs', hasJob);
  // SCENARIO 7 (UI): change a task on the server, go offline, tick the same task on the device, reconnect -> visible conflict -> explicit resolution
  const taskBox = page.locator('.task input[type=checkbox]').first(); check('field view lists checklist tasks', (await taskBox.count()) > 0);
  const serverTask = await page.evaluate(async () => { const r = await (await fetch('/api/v1/sync/pull', { credentials: 'same-origin' })).json(); const st = []; for (const t of r.tasks) { const pr = await fetch('/api/v1/work-order-tasks/' + t.id, { method: 'PATCH', credentials: 'same-origin', headers: { 'X-SB-CSRF': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ description: t.description + ' (edited in office)', version: t.version }) }); st.push(pr.status); } return st; });
  console.log('server edit ->', JSON.stringify(serverTask).slice(0, 200));
  await ctx.setOffline(true); await page.evaluate(() => window.dispatchEvent(new Event('offline'))); await taskBox.click(); await page.getByText('Waiting to sync').waitFor({ timeout: 4000 }); check('offline: change is queued on the device and shown as pending', (await page.getByText('pending sync').count()) > 0); await shot('18b-field-queued');
  await ctx.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.getByText(/conflict\(s\) need your decision/).waitFor({ timeout: 8000 }); check('reconnect: stale edit becomes a VISIBLE conflict (not silently overwritten)', true); await shot('18c-field-conflict');
  await page.getByRole('button', { name: 'Apply my change' }).click(); await page.waitForTimeout(800); check('conflict resolved explicitly by the user', (await page.getByText(/conflict\(s\) need your decision/).count()) === 0);
  await ctx.setOffline(true); await page.evaluate(() => window.dispatchEvent(new Event('offline'))); await page.waitForTimeout(300); check('offline banner shows', (await page.getByText(/You are offline/).count()) > 0); await shot('19-offline');
  await ctx.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event('online')));
  // sw registered
  await page.waitForTimeout(800); check('service worker registered', await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())));
  // basic a11y heuristics
  await page.setViewportSize({ width: 1360, height: 860 }); await page.goto(base + '/#/r/customers'); await page.waitForTimeout(500);
  const a11y = await page.evaluate(() => { const bad = []; document.querySelectorAll('button').forEach((b) => { if (!(b.textContent || '').trim() && !b.getAttribute('aria-label')) bad.push('button without name'); }); document.querySelectorAll('input:not([type=hidden]),select,textarea').forEach((i) => { const id = i.id; const lab = i.getAttribute('aria-label') || (id && document.querySelector(`label[for="${id}"]`)) || i.closest('label'); if (!lab) bad.push('unlabelled ' + i.tagName + ' ' + (i.placeholder || '')); }); if (!document.querySelector('main')) bad.push('no main landmark'); if (!document.documentElement.lang) bad.push('no lang'); return bad; });
  check('a11y heuristics: names, labels, landmarks, lang', a11y.length === 0, a11y.join('; '));
  // keyboard: tab reaches skip link first
  await page.goto(base + '/#/dashboard'); await page.reload(); await page.getByRole('heading', { name: 'Dashboard' }).waitFor(); await page.keyboard.press('Tab'); check('skip link is first tab stop', (await page.evaluate(() => document.activeElement?.className)) === 'skip');
} catch (e) { check('UNEXPECTED: ' + e.message.split('\n')[0], false); await page.screenshot({ path: join(out, 'zz-failure.png') }).catch(() => {}); console.log('DEBUG conflicts', await page.evaluate(async () => JSON.stringify(await (await fetch('/api/v1/sync/conflicts')).json()).slice(0, 600)).catch(() => '?')); }
const real = errors.filter((e) => !/Failed to load resource.*(401|404)|favicon/.test(e)); check('no console errors', real.length === 0, real.slice(0, 3).join(' | ')); check('no HTTP 5xx responses', failed.length === 0, failed.join(' | '));
await browser.close(); srv.kill();
writeFileSync(join(out, 'results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
const nf = results.filter((r) => !r.ok).length; console.log(`\n${results.length - nf}/${results.length} passed; screenshots in ${out}`); process.exit(nf ? 1 : 0);
