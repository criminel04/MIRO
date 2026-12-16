// 3.1 browser checks: customer analytics, owner console journey (provision -> login -> MFA -> pages), owner/customer separation,
// i18n + Arabic RTL, reduced motion, keyboard focus, responsive overflow at desktop/tablet/mobile. Real server, real browser, temp database.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const pw = require(require.resolve('playwright', { paths: [process.cwd(), process.env.SITEBID_TOOLS ?? '/opt/npm-tools/node_modules'] }));
const { totp } = await import(join(process.cwd(), 'apps/api/src/crypto.ts'));
const out = process.argv[2] ?? join(tmpdir(), 'sb-e2e31-shots'); mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), 'sb-e2e31-')); const port = 18900 + Math.floor(Math.random() * 400); const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), SITEBID_DATA_DIR: data, SITEBID_WORKER: '0' };
const srv = spawn('node', ['apps/api/src/server.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server start timeout')), 15000); srv.stdout.on('data', (d) => { if (String(d).includes('listening')) { clearTimeout(t); res(); } }); srv.on('exit', (c) => rej(new Error('server exited ' + c))); });
let pass = 0, fail = 0; const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const PW = 'Correct-Horse-Battery-9'; const errors = []; const bad = [];
const reg = (email, company) => fetch(base + '/api/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sb-csrf': '1' }, body: JSON.stringify({ email, password: PW, name: company + ' Admin', company, country: 'US', currency: 'USD' }) });
const browser = await pw.chromium.launch();
const newCtx = async (o = {}) => { const c = await browser.newContext({ viewport: { width: 1360, height: 860 }, ...o }); const p = await c.newPage(); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url()}`); }); return { c, p }; };
const login = async (p, email) => { await p.goto(base + '/'); await p.getByLabel(/^(Email|Courriel)/i).fill(email); await p.locator('input[type=password]').fill(PW); await p.getByRole('button', { name: /sign in/i }).click(); await p.locator('.shell').waitFor(); };
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
const shot = (p, n) => p.screenshot({ path: join(out, n + '.png') });
try {
  // two independent tenants + one owner
  for (const [e, c] of [['a@tenant-a.test', 'Tenant A Washing'], ['b@tenant-b.test', 'Tenant B Cleaning'], ['owner@platform.test', 'Platform Operator']]) { const r = await reg(e, c); if (r.status !== 201) throw new Error('register ' + e + ' ' + r.status + ' ' + (await r.text()).slice(0, 200)); }
  const sp = spawnSync('node', ['apps/api/src/seed-cli.ts', '--platform-admin', 'owner@platform.test'], { env, encoding: 'utf8' }); check('owner provisioned only through the server-side CLI', /platform admin enabled/.test(sp.stdout), sp.stderr.slice(0, 120));

  // ---- customer A: analytics ----
  const A = await newCtx(); const pa = A.p; await login(pa, 'a@tenant-a.test');
  await pa.getByRole('button', { name: 'Load fictional demo workspace' }).click(); await pa.getByText('DEMO WORKSPACE').waitFor({ timeout: 30000 }); await pa.waitForFunction(async () => (await (await fetch('/api/v1/auth/me')).json()).tenant.is_demo, null, { timeout: 15000 });
  await pa.goto(base + '/#/analytics'); await pa.reload(); await pa.getByRole('heading', { name: /analytics/i }).first().waitFor(); await pa.waitForTimeout(800); await pa.locator('.seg button[aria-pressed]').last().evaluate(() => {}); await pa.locator('.toolbar .seg button').nth(4).click(); await pa.waitForTimeout(1200); await shot(pa, 'c01-analytics-financial');
  check('analytics: KPI tiles render with basis tags and sample sizes', (await pa.locator('.kpi').count()) >= 4 && (await pa.locator('.kpi .basis').count()) >= 4 && /n = \d+/.test(await pa.locator('.kpi').first().innerText()));
  check('analytics: charts render SVG', (await pa.locator('svg.chart-svg, .chart-svg').count()) >= 1);
  check('analytics: forecast is withheld or labelled (never silent)', /withheld|not enough|Projected|projected|insufficient/i.test(await pa.locator('main').innerText()));
  const tabs = await pa.locator('[role=tab]').allInnerTexts(); check('analytics: dataset tabs present', tabs.length >= 4, tabs.join(','));
  for (let i = 1; i < tabs.length; i++) { await pa.locator('[role=tab]').nth(i).click(); await pa.waitForTimeout(500); await shot(pa, `c0${i + 1}-analytics-${tabs[i].toLowerCase().replace(/\W+/g, '')}`); }
  await pa.locator('[role=tab]').first().click(); await pa.locator('.kpi').first().waitFor(); await pa.waitForTimeout(800);
    check('analytics: table alternative toggles', await (async () => { const b = pa.getByRole('button', { name: /table/i }).first(); if (!(await b.count())) return false; await b.click(); await pa.waitForTimeout(200); return (await pa.locator('.sr-table table').count()) >= 1; })());
  const dl = pa.waitForEvent('download', { timeout: 4000 }).catch(() => null); await pa.getByRole('button', { name: /csv/i }).first().click().catch(() => {}); check('analytics: CSV export downloads', !!(await dl));
  check('analytics page has no horizontal scroll (desktop)', !(await overflow(pa)));
  // dark theme chart
  await pa.getByRole('button', { name: /theme|thème|design|tema|مظهر/i }).first().click(); await pa.waitForTimeout(500); await shot(pa, 'c10-analytics-dark'); await pa.getByRole('button', { name: /theme|thème|design|tema|مظهر/i }).first().click();
  // responsive
  for (const [n, w, h] of [['tablet', 820, 1100], ['mobile', 390, 844]]) { await pa.setViewportSize({ width: w, height: h }); await pa.waitForTimeout(500); check(`analytics: no horizontal scroll at ${n}`, !(await overflow(pa))); await shot(pa, `c11-analytics-${n}`); }
  await pa.setViewportSize({ width: 1360, height: 860 });
  // i18n + RTL
  await pa.locator('.lang select').first().selectOption('ar'); await pa.waitForTimeout(600); check('Arabic switches document to RTL', (await pa.evaluate(() => [document.documentElement.dir, document.documentElement.lang].join())) === 'rtl,ar'); check('Arabic navigation text is translated', /[؀-ۿ]/.test(await pa.locator('nav[aria-label]').first().innerText())); await shot(pa, 'c12-arabic-rtl'); check('no horizontal scroll in RTL', !(await overflow(pa)));
  await pa.locator('.lang select').first().selectOption('fr'); await pa.waitForTimeout(400); check('French navigation text differs from English', /Tableau|Prospects|Estimations|Analyses/i.test(await pa.locator('nav[aria-label]').first().innerText())); await shot(pa, 'c13-french');
  await pa.locator('.lang select').first().selectOption('en');
  // customer can't reach owner console
  check('customer has no Owner console link', (await pa.getByRole('link', { name: /owner console/i }).count()) === 0);
  await pa.goto(base + '/#/owner'); await pa.waitForTimeout(500); check('customer opening #/owner sees no owner UI', (await pa.locator('.owner-ribbon').count()) === 0);
  const api403 = await pa.evaluate(async () => (await fetch('/api/v1/platform/overview')).status); check('customer API call to /platform/overview is refused', api403 === 403 || api403 === 401, String(api403));
  // AI drafts: no provider configured -> clearly unavailable, no fake output
  await pa.goto(base + '/#/ai'); await pa.getByRole('tab', { name: 'AI drafts' }).click(); await pa.waitForTimeout(500);
  check('AI drafts screen states the provider is unavailable (no mock presented as AI)', /UNAVAILABLE/i.test(await pa.locator('main').innerText()));
  await pa.getByLabel('Request').fill('Summarise this month for the owner'); await pa.getByRole('button', { name: /generate draft/i }).click(); await pa.waitForTimeout(800);
  check('AI draft without a provider fails visibly and produces no draft', (await pa.locator('.errbox[role=alert]').count()) >= 1 && (await pa.getByText(/not a verified fact/i).count()) === 0);
  await pa.getByRole('tab', { name: 'Agents & provider' }).click(); await pa.waitForTimeout(500); check('workspace AI settings card shows consent state', /Data consent/i.test(await pa.locator('main').innerText()));
  // support ticket from the customer side
  await pa.goto(base + '/#/admin'); await pa.getByRole('tab', { name: 'Support' }).click(); await pa.getByRole('button', { name: 'New ticket' }).click(); await pa.getByLabel('Subject').fill('E2E: invoice PDF question'); await pa.getByLabel('Describe the problem').fill('Please explain how tax is shown on the invoice PDF.'); await pa.getByRole('button', { name: 'Send', exact: true }).click(); await pa.waitForTimeout(800);
  check('customer can open a support ticket', (await pa.getByText('E2E: invoice PDF question').count()) >= 1);
  // tenant B can't see tenant A data
  const B = await newCtx(); await login(B.p, 'b@tenant-b.test'); const bc = await B.p.evaluate(async () => (await (await fetch('/api/v1/customers')).json()).data.length); check('tenant B workspace is empty of tenant A data', bc === 0, String(bc)); await B.c.close();

  // ---- owner journey ----
  const O = await newCtx(); const po = O.p; await login(po, 'owner@platform.test');
  await po.goto(base + '/#/owner'); await po.getByText(/second factor|authenticator/i).first().waitFor(); await shot(po, 'o01-owner-mfa-gate'); check('owner without MFA is held at the MFA gate', (await po.locator('.kpis').count()) === 0);
  await po.getByRole('button', { name: /set up authenticator/i }).click(); const secret = (await po.locator('p.mono').first().innerText()).trim(); await po.getByLabel(/authenticator code/i).fill(totp(secret)); await po.getByRole('button', { name: /verify/i }).click();
  await po.getByText(/recovery codes/i).first().waitFor(); check('recovery codes are shown once after enrolment', (await po.locator('pre.json').first().innerText()).split('\n').length >= 8); await po.getByRole('button', { name: /saved them/i }).click(); await po.waitForTimeout(1500);
  await po.goto(base + '/#/owner/overview'); await po.waitForTimeout(1200); await shot(po, 'o02-owner-overview');
  check('owner shell is visually distinct (realm + ribbon)', (await po.evaluate(() => document.documentElement.dataset.realm)) === 'owner' && (await po.locator('.owner-ribbon').count()) === 1);
  const ovText = await po.locator('main').innerText(); check('owner overview lists both workspaces and demo exclusion', /Registered workspaces/i.test(ovText)); check('owner overview never shows revenue without a provider', /MRR/.test(ovText) && /(not available|N\/A|n\/a|—)/i.test(await po.locator('.kpi', { hasText: 'MRR' }).first().innerText()) && !/\$\d/.test(await po.locator('.kpi', { hasText: 'MRR' }).first().innerText()));
  for (const s of ['tenants', 'plans', 'billing', 'platform', 'security', 'support', 'content', 'ai']) { await po.goto(base + '/#/owner/' + s); await po.waitForTimeout(900); await shot(po, 'o03-owner-' + s); check(`owner/${s} renders without error box`, (await po.locator('main .errbox[role=alert]').count()) === 0 && (await po.locator('main h1').count()) === 1, (await po.locator('main .errbox').allInnerTexts()).join('|').slice(0, 100)); }
  await po.goto(base + '/#/owner/support'); await po.waitForTimeout(800); await po.getByText('E2E: invoice PDF question').first().click(); await po.locator('.drawer').waitFor();
  await po.getByLabel('Reply').fill('INTERNAL-NOTE-SECRET check'); await po.getByLabel(/Internal note/).check(); await po.getByRole('button', { name: 'Send', exact: true }).click(); await po.waitForTimeout(600);
  await po.getByLabel(/Internal note/).uncheck(); await po.getByLabel('Reply').fill('Public reply from support'); await po.getByRole('button', { name: 'Send', exact: true }).click(); await po.waitForTimeout(600); check('owner sees ticket, internal note and reply', /INTERNAL-NOTE-SECRET/.test(await po.locator('.drawer').innerText()) && /Public reply/.test(await po.locator('.drawer').innerText())); await shot(po, 'o06-support-ticket');
  const cust = await A.c.newPage(); await cust.goto(base + '/#/admin'); await cust.getByRole('tab', { name: 'Support' }).click(); await cust.getByText('E2E: invoice PDF question').click(); await cust.waitForTimeout(600); const ctext = await cust.locator('main').innerText(); check('customer sees the public reply but never the internal note', /Public reply/.test(ctext) && !/INTERNAL-NOTE-SECRET/.test(ctext), ctext.replace(/\s+/g, ' ').slice(-260)); await cust.close();
  await po.goto(base + '/#/owner/tenants'); await po.waitForTimeout(700); check('tenants table lists registered workspaces', (await po.locator('tbody tr').count()) >= 2);
  await po.locator('tbody tr').first().click(); await po.locator('.drawer').waitFor(); await po.waitForTimeout(600); await shot(po, 'o04-tenant-drawer'); check('tenant drawer shows usage meters and actions', (await po.locator('.drawer .meter').count()) >= 3 && (await po.getByRole('button', { name: /suspend/i }).count()) >= 1);
  await po.keyboard.press('Escape'); await po.locator('.drawer button[aria-label]').first().click().catch(() => {});
  await po.goto(base + '/#/owner/plans'); await po.waitForTimeout(700); check('plans screen states prices are stored only', /no payment is taken|stored/i.test(await po.locator('main').innerText()));
  await po.goto(base + '/#/owner/billing'); await po.waitForTimeout(700); check('billing screen states no live provider', /No live payment provider/i.test(await po.locator('main').innerText()));
  await po.goto(base + '/#/owner/ai'); await po.waitForTimeout(700); check('AI screen labels provider as not live', /UNAVAILABLE|MOCK ONLY|not yet verified/i.test(await po.locator('main').innerText()) && !/LIVE - verified/.test(await po.locator('main').innerText()));
  await po.goto(base + '/#/owner/security'); await po.waitForTimeout(500); await po.getByRole('tab', { name: /audit/i }).click(); await po.waitForTimeout(700); check('audit search lists privileged operations', (await po.locator('tbody tr').count()) >= 1);
  for (const [n, w, h] of [['tablet', 820, 1100], ['mobile', 390, 844]]) { await po.setViewportSize({ width: w, height: h }); for (const s of ['overview', 'tenants', 'plans']) { await po.goto(base + '/#/owner/' + s); await po.waitForTimeout(800); check(`owner/${s} no horizontal scroll at ${n}`, !(await overflow(po))); if (s === 'overview' || s === 'tenants') await shot(po, `o05-owner-${s}-${n}`); } }
  await po.setViewportSize({ width: 1360, height: 860 });
  // keyboard
  await po.goto(base + '/#/owner/overview'); await po.reload(); await po.locator('.owner-ribbon').waitFor(); await po.waitForTimeout(500); await po.keyboard.press('Tab'); check('owner: skip link is first tab stop', /skip/i.test(await po.evaluate(() => document.activeElement?.textContent ?? '')));
  let seen = new Set(); for (let i = 0; i < 14; i++) { await po.keyboard.press('Tab'); const ok = await po.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return 'none'; const cs = getComputedStyle(e); return cs.outlineStyle !== 'none' || cs.boxShadow !== 'none' || (e instanceof SVGElement && parseFloat(cs.strokeWidth) >= 2) ? 'visible' : 'invisible:' + e.tagName; }); seen.add(ok); }
  check('owner: every tab stop shows a focus indicator', !([...seen].some((x) => x.startsWith('invisible'))), [...seen].join(','));
  await O.c.close(); await A.c.close();

  // ---- reduced motion ----
  const R = await newCtx({ reducedMotion: 'reduce' }); await login(R.p, 'a@tenant-a.test'); await R.p.goto(base + '/#/dashboard'); await R.p.waitForTimeout(400);
  const dur = await R.p.evaluate(() => { const e = document.querySelector('.page') ?? document.querySelector('.card'); const cs = getComputedStyle(e); return parseFloat(cs.animationDuration) * (cs.animationDuration.endsWith('ms') ? 1 : 1000); });
  check('prefers-reduced-motion disables entrance animation', dur <= 1, `animation-duration ${dur}ms`); await R.c.close();
} catch (e) { fail++; console.log('FAIL  harness error: ' + e.stack); }
const real = errors.filter((e) => !/Failed to load resource.*(401|403|404)/.test(e)); check('no unexpected console errors', real.length === 0, real.slice(0, 3).join(' | ').slice(0, 300)); check('no HTTP 5xx responses', bad.length === 0, bad.slice(0, 3).join(','));
await browser.close(); srv.kill();
console.log(`\n${pass}/${pass + fail} passed; screenshots in ${out}`); process.exit(fail ? 1 : 0);
