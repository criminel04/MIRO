// SITEBID PRO 3.1 — analytics datasets for the customer workspace.
// Every figure is computed from recorded rows of the caller's tenant. Nothing is estimated unless labelled; a forecast is returned only
// when a documented statistical gate is met. Each KPI carries its basis (actual / estimated / projected), its sample size and a
// previous-period comparison. Amounts are integer minor units in the tenant currency.
import type { App, Ctx } from '../core.ts';
import { need, can } from '../core.ts';
import type { Row } from '../db.ts';
import { bad } from '../util.ts';
import { moduleRegistrars } from '../app.ts';

export type Basis = 'actual' | 'estimated' | 'projected' | 'simulated';
export interface Kpi { key: string; label: string; value: number | null; previous: number | null; unit: 'money' | 'count' | 'ratio' | 'hours' | 'days'; basis: Basis; sample_size: number; note?: string }
export interface Period { from: string; to: string; days: number; granularity: 'day' | 'week' | 'month'; range: string }

const DAY = 864e5; const iso = (t: number) => new Date(t).toISOString().slice(0, 10); const ms = (d: string) => Date.parse(d + 'T00:00:00Z');
export const MIN_SAMPLE = 10; // minimum number of observations before a rate is shown as a number

export function resolvePeriod(q: URLSearchParams): { cur: Period; prev: { from: string; to: string } } {
  const asof = q.get('asof') ?? iso(Date.now()); if (!/^\d{4}-\d{2}-\d{2}$/.test(asof) || Number.isNaN(ms(asof))) throw bad('asof must be YYYY-MM-DD');
  const range = q.get('range') ?? '30d'; let from: string, to = asof;
  const back = (n: number) => iso(ms(asof) - (n - 1) * DAY);
  switch (range) {
    case 'today': from = asof; break; case '7d': from = back(7); break; case '30d': from = back(30); break; case '90d': from = back(90); break;
    case '12m': { const d = new Date(ms(asof)); d.setUTCFullYear(d.getUTCFullYear() - 1); d.setUTCDate(d.getUTCDate() + 1); from = iso(d.getTime()); break; }
    case 'custom': { from = q.get('from') ?? ''; to = q.get('to') ?? ''; if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw bad('custom range needs from and to as YYYY-MM-DD'); break; }
    default: throw bad('range must be today, 7d, 30d, 90d, 12m or custom');
  }
  if (to < from) throw bad('to must not be before from'); const days = Math.round((ms(to) - ms(from)) / DAY) + 1; if (days > 3660) throw bad('range may not exceed 10 years');
  const prevTo = iso(ms(from) - DAY), prevFrom = iso(ms(from) - days * DAY);
  return { cur: { from, to, days, range, granularity: days <= 31 ? 'day' : days <= 120 ? 'week' : 'month' }, prev: { from: prevFrom, to: prevTo } };
}
const monday = (d: string) => { const t = ms(d); const wd = (new Date(t).getUTCDay() + 6) % 7; return iso(t - wd * DAY); };
export const bucketKey = (d: string, g: Period['granularity']) => g === 'day' ? d.slice(0, 10) : g === 'month' ? d.slice(0, 7) : monday(d.slice(0, 10));
/** Every bucket key from..to so that empty buckets are real zeros rather than gaps. */
export function bucketKeys(from: string, to: string, g: Period['granularity']): string[] {
  const out: string[] = []; let t = ms(from); const end = ms(to);
  while (t <= end) { const k = bucketKey(iso(t), g); if (out[out.length - 1] !== k) out.push(k); t += g === 'month' ? 28 * DAY : g === 'week' ? 7 * DAY : DAY; if (g === 'month') { const nk = bucketKey(iso(t), 'month'); if (nk === k) t += 3 * DAY; } }
  return out.filter((k, i) => out.indexOf(k) === i);
}
function series(rows: Row[], p: Period, fill = 0) { const keys = bucketKeys(p.from, p.to, p.granularity); const m = new Map(keys.map((k) => [k, fill])); for (const r of rows) { const k = bucketKey(r.d, p.granularity); if (m.has(k)) m.set(k, (m.get(k) ?? 0) + r.v); } return keys.map((k) => ({ key: k, value: m.get(k) ?? 0 })); }
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const kpi = (key: string, label: string, value: number | null, previous: number | null, unit: Kpi['unit'], basis: Basis, sample_size: number, note?: string): Kpi => ({ key, label, value, previous, unit, basis, sample_size, ...(note ? { note } : {}) });

// two-sided 95% t critical values for df 1..30 (df>30 -> 1.96-ish); used only by the forecast gate
const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
const tcrit = (df: number) => (df <= 30 ? T95[df - 1]! : df <= 60 ? 2.0 : 1.96);
/** Ordinary least squares trend with a prediction band. Returns null (and a reason) unless the trend is statistically distinguishable from flat. */
export function trendForecast(values: number[], horizon: number): { ok: true; slope: number; intercept: number; r2: number; t: number; points: { i: number; fit: number; lo: number; hi: number }[] } | { ok: false; reason: string } {
  const n = values.length; if (n < 12) return { ok: false, reason: `Forecast withheld: ${n} months of history, at least 12 are required.` };
  if (values.filter((v) => v > 0).length < 9) return { ok: false, reason: 'Forecast withheld: fewer than 9 of the months contain any recorded revenue.' };
  const xs = values.map((_, i) => i); const mx = xs.reduce((a, b) => a + b, 0) / n, my = values.reduce((a, b) => a + b, 0) / n;
  const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0), sxy = xs.reduce((s, x, i) => s + (x - mx) * (values[i]! - my), 0); const slope = sxy / sxx, intercept = my - slope * mx;
  const sse = values.reduce((s, y, i) => s + (y - (intercept + slope * i)) ** 2, 0), sst = values.reduce((s, y) => s + (y - my) ** 2, 0); const df = n - 2; const se = Math.sqrt(sse / df); const t = se === 0 ? Infinity : slope / (se / Math.sqrt(sxx)); const r2 = sst === 0 ? 0 : 1 - sse / sst;
  if (!(Math.abs(t) >= tcrit(df))) return { ok: false, reason: `Forecast withheld: the monthly trend is not statistically distinguishable from flat (|t| = ${Number.isFinite(t) ? Math.abs(t).toFixed(2) : 'inf'} < ${tcrit(df)}; 95% level).` };
  const pts = []; for (let h = 1; h <= horizon; h++) { const i = n - 1 + h; const fit = intercept + slope * i; const half = tcrit(df) * se * Math.sqrt(1 + 1 / n + (i - mx) ** 2 / sxx); pts.push({ i, fit: Math.max(0, fit), lo: Math.max(0, fit - half), hi: Math.max(0, fit + half) }); }
  return { ok: true, slope, intercept, r2, t, points: pts };
}

export function registerAnalytics(app: App) {
  const report = (c: Ctx, domain: string, perms: string[]) => {
    const p = need(c, 'reports:view'); for (const x of perms) need(c, x); const { cur, prev } = resolvePeriod(c.query); const t = p.tenantId;
    const tenant = app.db.get('SELECT currency FROM tenants WHERE id = ?', [t])!; const cur$ = tenant.currency as string;
    const tf = c.query.get('include_test') === '1' ? '1=1' : 'p.is_test = 0';
    return { p, t, cur, prev, cur$, tf, warnings: [] as string[], base: { domain, currency: cur$ } };
  };
  const n = (sql: string, params: unknown[]) => Number(app.db.get(sql, params)?.x ?? 0);
  const done = (r: ReturnType<typeof report>, body: Row) => ({ ...r.base, period: r.cur, previous_period: r.prev, generated_at: new Date().toISOString(), basis_note: 'Computed from recorded rows of this workspace. Basis tags: actual = recorded; estimated = produced by the estimating engine; projected = statistical trend (only when the gate is met); simulated = what-if.', warnings: r.warnings, ...body });

  // ------------------------------------------------------------------ FINANCIAL
  app.get('/api/v1/analytics/financial', 'tenant', (c) => {
    const r = report(c, 'financial', ['invoices:read', 'payments:read']); const { t, cur, prev, cur$, tf } = r;
    const invSum = (a: string, b: string) => app.db.get(`SELECT COALESCE(SUM(total),0) x, COUNT(*) n FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND status NOT IN ('void','draft') AND currency = ? AND issue_date BETWEEN ? AND ?`, [t, cur$, a, b])!;
    const paySum = (a: string, b: string) => app.db.get(`SELECT COALESCE(SUM(p.amount),0) x, COUNT(*) n FROM payments p JOIN invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id WHERE p.tenant_id = ? AND ${tf} AND i.currency = ? AND p.received_on BETWEEN ? AND ?`, [t, cur$, a, b])!;
    const expSum = (a: string, b: string) => app.db.get('SELECT COALESCE(SUM(amount),0) x, COUNT(*) n FROM expenses WHERE tenant_id = ? AND incurred_on BETWEEN ? AND ?', [t, a, b])!;
    const ci = invSum(cur.from, cur.to), pi = invSum(prev.from, prev.to), cp = paySum(cur.from, cur.to), pp = paySum(prev.from, prev.to), ce = expSum(cur.from, cur.to), pe = expSum(prev.from, prev.to);
    const foreign = n(`SELECT COUNT(*) x FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND currency != ? AND status NOT IN ('void','draft') AND issue_date BETWEEN ? AND ?`, [t, cur$, cur.from, cur.to]); if (foreign) r.warnings.push(`${foreign} invoice(s) in another currency are excluded; no exchange rates are applied.`);
    const testPays = c.query.get('include_test') === '1' ? 0 : n('SELECT COUNT(*) x FROM payments WHERE tenant_id = ? AND is_test = 1 AND received_on BETWEEN ? AND ?', [t, cur.from, cur.to]); if (testPays) r.warnings.push(`${testPays} payment(s) are marked as test payments and are excluded from received revenue.`);
    // AR + aging as of the end of the period (open invoices only; "today" semantics use the period end)
    const open = app.db.all(`SELECT i.id, i.total, i.due_date, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.tenant_id=i.tenant_id AND p.invoice_id=i.id AND ${tf}),0) AS paid FROM invoices i WHERE i.tenant_id = ? AND i.deleted_at IS NULL AND i.currency = ? AND i.status IN ('sent','partial','overdue')`, [t, cur$]);
    const buckets = [['Not yet due', 0], ['1–30 days', 0], ['31–60 days', 0], ['61–90 days', 0], ['Over 90 days', 0], ['No due date', 0]] as [string, number][]; let ar = 0;
    for (const i of open) { const bal = Math.max(0, i.total - i.paid); if (!bal) continue; ar += bal; if (!i.due_date) { buckets[5]![1] += bal; continue; } const late = Math.floor((ms(cur.to) - ms(i.due_date)) / DAY); buckets[late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4]![1] += bal; }
    // monthly series
    const iRows = app.db.all(`SELECT issue_date d, total v FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND status NOT IN ('void','draft') AND currency = ? AND issue_date BETWEEN ? AND ?`, [t, cur$, cur.from, cur.to]);
    const pRows = app.db.all(`SELECT p.received_on d, p.amount v FROM payments p JOIN invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id WHERE p.tenant_id = ? AND ${tf} AND i.currency = ? AND p.received_on BETWEEN ? AND ?`, [t, cur$, cur.from, cur.to]);
    const trend = series(iRows, cur).map((x, k) => ({ key: x.key, invoiced: x.value, received: series(pRows, cur)[k]!.value }));
    const expenseByCat = app.db.all('SELECT category, SUM(amount) amount, COUNT(*) n FROM expenses WHERE tenant_id = ? AND incurred_on BETWEEN ? AND ? GROUP BY category ORDER BY amount DESC', [t, cur.from, cur.to]);
    // profitability waterfall from completed jobs that have recorded actuals
    const wf = app.db.get(`SELECT COUNT(*) n, COALESCE(SUM(a.revenue),0) rev, COALESCE(SUM(a.actual_labor_cost),0) lab, COALESCE(SUM(a.actual_materials_cost),0) mat, COALESCE(SUM(a.actual_equipment_cost),0) eq, COALESCE(SUM(a.actual_travel_cost),0) tr, COALESCE(SUM(a.actual_other_cost),0) oth FROM job_actuals a JOIN jobs j ON j.tenant_id=a.tenant_id AND j.id=a.job_id WHERE a.tenant_id = ? AND j.deleted_at IS NULL AND j.status = 'completed' AND substr(j.completed_at,1,10) BETWEEN ? AND ?`, [t, cur.from, cur.to])!;
    const noAct = n(`SELECT COUNT(*) x FROM jobs j WHERE j.tenant_id = ? AND j.deleted_at IS NULL AND j.status = 'completed' AND substr(j.completed_at,1,10) BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM job_actuals a WHERE a.tenant_id=j.tenant_id AND a.job_id=j.id)`, [t, cur.from, cur.to]); if (noAct) r.warnings.push(`${noAct} completed job(s) have no recorded actuals and are left out of the profit waterfall.`);
    const cost = wf.lab + wf.mat + wf.eq + wf.tr + wf.oth;
    const waterfall = wf.n ? { basis: 'actual' as Basis, sample_size: wf.n, steps: [{ label: 'Job revenue', value: wf.rev, kind: 'total' }, { label: 'Labour', value: -wf.lab, kind: 'delta' }, { label: 'Materials', value: -wf.mat, kind: 'delta' }, { label: 'Equipment', value: -wf.eq, kind: 'delta' }, { label: 'Travel', value: -wf.tr, kind: 'delta' }, { label: 'Other', value: -wf.oth, kind: 'delta' }, { label: 'Job gross profit', value: wf.rev - cost, kind: 'total' }] } : null;
    // forecast: monthly invoiced for the trailing 24 months before the period end
    const hist = app.db.all(`SELECT substr(issue_date,1,7) m, SUM(total) s FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND status NOT IN ('void','draft') AND currency = ? AND issue_date IS NOT NULL AND issue_date <= ? GROUP BY m ORDER BY m`, [t, cur$, cur.to]);
    let months: { m: string; v: number }[] = []; if (hist.length) { const first = hist[0]!.m as string; const endM = cur.to.slice(0, 7); let y = +first.slice(0, 4), mo = +first.slice(5, 7); const map = new Map(hist.map((h) => [h.m as string, h.s as number])); while (`${y}-${String(mo).padStart(2, '0')}` <= endM) { const k = `${y}-${String(mo).padStart(2, '0')}`; months.push({ m: k, v: map.get(k) ?? 0 }); mo++; if (mo > 12) { mo = 1; y++; } } months = months.slice(-24); }
    const lastFull = months.slice(0, -1); // the current (partial) month is never used to fit a trend
    const fc = trendForecast(lastFull.map((x) => x.v), 3); const nextMonth = (m: string, h: number) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + h, 1)); return d.toISOString().slice(0, 7); };
    const forecast = fc.ok ? { status: 'projected', basis: 'projected' as Basis, method: 'Ordinary least squares on monthly invoiced totals; 95% prediction interval; current partial month excluded.', history: lastFull, r2: fc.r2, t_statistic: fc.t, points: fc.points.map((x, k) => ({ month: nextMonth(lastFull[lastFull.length - 1]!.m, k + 1), fit: Math.round(x.fit), lo: Math.round(x.lo), hi: Math.round(x.hi) })), caveat: 'A statistical trend, not a commitment: it assumes the past pattern continues and ignores seasonality.' } : { status: 'withheld', reason: fc.reason, history: lastFull };
    return done(r, {
      kpis: [kpi('invoiced', 'Invoiced', ci.x, pi.x, 'money', 'actual', ci.n), kpi('received', 'Payments received', cp.x, pp.x, 'money', 'actual', cp.n, 'Excludes test payments'), kpi('expenses', 'Expenses recorded', ce.x, pe.x, 'money', 'actual', ce.n), kpi('ar', 'Open receivables', ar, null, 'money', 'actual', open.length, 'Balance of sent/partial/overdue invoices at the end of the period'), kpi('collection', 'Collected ÷ invoiced', ratio(cp.x, ci.x), ratio(pp.x, pi.x), 'ratio', 'actual', ci.n, 'Same-period ratio; payments may relate to earlier invoices')],
      trend, ar_aging: buckets.map(([label, amount]) => ({ label, amount })), expenses_by_category: expenseByCat, waterfall, forecast,
    });
  }, { perm: 'reports:view' });

  // ------------------------------------------------------------------ SALES
  app.get('/api/v1/analytics/sales', 'tenant', (c) => {
    const r = report(c, 'sales', ['opportunities:read']); const { t, cur, prev } = r;
    const closed = (a: string, b: string) => app.db.get(`SELECT COUNT(*) n, SUM(CASE WHEN status='won' THEN 1 ELSE 0 END) w, COALESCE(SUM(CASE WHEN status='won' THEN value ELSE 0 END),0) wv FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND status != 'open' AND substr(closed_at,1,10) BETWEEN ? AND ?`, [t, a, b])!;
    const cc = closed(cur.from, cur.to), pc = closed(prev.from, prev.to); const created = (a: string, b: string) => n('SELECT COUNT(*) x FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND substr(created_at,1,10) BETWEEN ? AND ?', [t, a, b]);
    const leads = (a: string, b: string) => n('SELECT COUNT(*) x FROM leads WHERE tenant_id = ? AND deleted_at IS NULL AND substr(created_at,1,10) BETWEEN ? AND ?', [t, a, b]);
    const winRate = (x: Row) => (x.n >= MIN_SAMPLE ? x.w / x.n : null); if (cc.n && cc.n < MIN_SAMPLE) r.warnings.push(`Win rate withheld: only ${cc.n} opportunities closed in this period (minimum ${MIN_SAMPLE}).`);
    const pipe = app.db.get(`SELECT COUNT(*) n, COALESCE(SUM(value),0) v FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'open'`, [t])!;
    const stages = app.db.all(`SELECT COALESCE(s.name,'No stage') AS stage, COALESCE(s.position, 999) pos, COUNT(*) n, COALESCE(SUM(o.value),0) value FROM opportunities o LEFT JOIN pipeline_stages s ON s.tenant_id=o.tenant_id AND s.id=o.stage_id WHERE o.tenant_id = ? AND o.deleted_at IS NULL AND o.status = 'open' GROUP BY s.name, s.position ORDER BY pos`, [t]).map((x) => ({ stage: x.stage, count: x.n, value: x.value }));
    const lost = app.db.all(`SELECT COALESCE(NULLIF(lost_reason,''),'No reason recorded') reason, COUNT(*) n, SUM(CASE WHEN lost_to_price = 1 THEN 1 ELSE 0 END) price FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'lost' AND substr(closed_at,1,10) BETWEEN ? AND ? GROUP BY reason ORDER BY n DESC LIMIT 12`, [t, cur.from, cur.to]);
    const sources = app.db.all(`SELECT COALESCE(NULLIF(source,''),'Unknown') source, COUNT(*) n FROM leads WHERE tenant_id = ? AND deleted_at IS NULL AND substr(created_at,1,10) BETWEEN ? AND ? GROUP BY source ORDER BY n DESC LIMIT 10`, [t, cur.from, cur.to]);
    const funnel = [{ label: 'Leads created', value: leads(cur.from, cur.to) }, { label: 'Leads converted', value: n('SELECT COUNT(*) x FROM leads WHERE tenant_id = ? AND deleted_at IS NULL AND converted_customer_id IS NOT NULL AND substr(created_at,1,10) BETWEEN ? AND ?', [t, cur.from, cur.to]) }, { label: 'Opportunities created', value: created(cur.from, cur.to) }, { label: 'Estimates sent or decided', value: n(`SELECT COUNT(*) x FROM estimates WHERE tenant_id = ? AND deleted_at IS NULL AND is_template = 0 AND status IN ('sent','won','lost','expired') AND substr(created_at,1,10) BETWEEN ? AND ?`, [t, cur.from, cur.to]) }, { label: 'Won', value: cc.w ?? 0 }];
    const cycle = app.db.all(`SELECT substr(created_at,1,10) a, substr(closed_at,1,10) b FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'won' AND closed_at IS NOT NULL AND substr(closed_at,1,10) BETWEEN ? AND ?`, [t, cur.from, cur.to]).map((x) => Math.max(0, Math.round((ms(x.b) - ms(x.a)) / DAY)));
    const wonRows = app.db.all(`SELECT substr(closed_at,1,10) d, value v FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'won' AND substr(closed_at,1,10) BETWEEN ? AND ?`, [t, cur.from, cur.to]);
    const lostRows = app.db.all(`SELECT substr(closed_at,1,10) d, value v FROM opportunities WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'lost' AND substr(closed_at,1,10) BETWEEN ? AND ?`, [t, cur.from, cur.to]);
    const w = series(wonRows, cur), l = series(lostRows, cur);
    return done(r, {
      kpis: [kpi('won_value', 'Won value', cc.wv, pc.wv, 'money', 'actual', cc.w ?? 0), kpi('win_rate', 'Win rate', winRate(cc), winRate(pc), 'ratio', 'actual', cc.n, `Shown only with at least ${MIN_SAMPLE} closed opportunities`), kpi('new_opps', 'New opportunities', created(cur.from, cur.to), created(prev.from, prev.to), 'count', 'actual', created(cur.from, cur.to)), kpi('new_leads', 'New leads', leads(cur.from, cur.to), leads(prev.from, prev.to), 'count', 'actual', leads(cur.from, cur.to)), kpi('pipeline', 'Open pipeline', pipe.v, null, 'money', 'actual', pipe.n, 'Face value of open opportunities, not a forecast'), kpi('cycle', 'Average days to win', cycle.length >= 3 ? Math.round((cycle.reduce((a, b) => a + b, 0) / cycle.length) * 10) / 10 : null, null, 'days', 'actual', cycle.length, 'Needs at least 3 wins in the period')],
      funnel, funnel_note: 'Activity counts within the period, not a cohort: a lead created earlier may convert inside it.', pipeline_by_stage: stages, lost_reasons: lost, lead_sources: sources, outcomes: w.map((x, k) => ({ key: x.key, won: x.value, lost: l[k]!.value })),
    });
  }, { perm: 'reports:view' });

  // ------------------------------------------------------------------ OPERATIONS
  app.get('/api/v1/analytics/operations', 'tenant', (c) => {
    const r = report(c, 'operations', ['jobs:read']); const { t, cur, prev } = r;
    const doneJobs = (a: string, b: string) => app.db.all(`SELECT j.id, j.crew_id, j.scheduled_end, j.completed_at, j.estimated_hours, j.estimated_cost, a.actual_hours, a.rework_hours, a.scope_change, (a.actual_labor_cost + a.actual_materials_cost + a.actual_equipment_cost + a.actual_travel_cost + a.actual_other_cost) AS actual_cost FROM jobs j LEFT JOIN job_actuals a ON a.tenant_id=j.tenant_id AND a.job_id=j.id WHERE j.tenant_id = ? AND j.deleted_at IS NULL AND j.status = 'completed' AND substr(j.completed_at,1,10) BETWEEN ? AND ?`, [t, a, b]);
    const cj = doneJobs(cur.from, cur.to), pj = doneJobs(prev.from, prev.to);
    const onTime = (js: Row[]) => { const k = js.filter((j) => j.scheduled_end && j.completed_at); return { n: k.length, rate: k.length >= MIN_SAMPLE ? k.filter((j) => j.completed_at.slice(0, 10) <= j.scheduled_end.slice(0, 10)).length / k.length : null }; };
    const hrs = (js: Row[]) => js.filter((j) => j.actual_hours != null); const ch = hrs(cj), ph = hrs(pj); const sum = (rows: Row[], k: string) => rows.reduce((s, x) => s + (x[k] ?? 0), 0);
    const incidents = (a: string, b: string) => n('SELECT COUNT(*) x FROM job_incidents WHERE tenant_id = ? AND substr(created_at,1,10) BETWEEN ? AND ?', [t, a, b]);
    const hoursRows = app.db.all(`SELECT substr(completed_at,1,10) d, 1 v FROM jobs WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'completed' AND substr(completed_at,1,10) BETWEEN ? AND ?`, [t, cur.from, cur.to]);
    const byStatus = app.db.all('SELECT status, COUNT(*) n FROM jobs WHERE tenant_id = ? AND deleted_at IS NULL GROUP BY status', [t]);
    const te = app.db.all(`SELECT started_at, hours FROM time_entries WHERE tenant_id = ? AND started_at IS NOT NULL AND substr(started_at,1,10) BETWEEN ? AND ? LIMIT 50000`, [t, cur.from, cur.to]);
    const heat = Array.from({ length: 7 }, () => Array<number>(24).fill(0)); for (const e of te) { const d = new Date(e.started_at); if (!Number.isNaN(d.getTime())) heat[(d.getUTCDay() + 6) % 7]![d.getUTCHours()]! += e.hours ?? 0; }
    const crews = app.db.all('SELECT id, name FROM crews WHERE tenant_id = ?', [t]).map((cr) => { const js = cj.filter((j) => j.crew_id === cr.id); const ot = onTime(js); const wh = js.filter((j) => j.actual_hours != null && j.estimated_hours > 0); const err = wh.length ? wh.reduce((s, j) => s + (j.actual_hours - j.estimated_hours) / j.estimated_hours, 0) / wh.length : null; const rw = wh.length ? sum(wh, 'rework_hours') / Math.max(1e-9, sum(wh, 'actual_hours')) : null; return { crew: cr.name, jobs: js.length, on_time: js.filter((j) => j.scheduled_end && j.completed_at).length >= 3 ? js.filter((j) => j.scheduled_end && j.completed_at && j.completed_at.slice(0, 10) <= j.scheduled_end.slice(0, 10)).length / js.filter((j) => j.scheduled_end && j.completed_at).length : null, hours_variance: wh.length >= 3 ? err : null, rework_share: wh.length >= 3 ? rw : null, sample_size: js.length, _ot: ot.n }; }).filter((x) => x.jobs > 0);
    const radarOk = crews.filter((x) => x.on_time != null && x.hours_variance != null && x.rework_share != null).length >= 3;
    if (!radarOk && crews.length) r.warnings.push('Crew comparison radar withheld: it needs at least 3 crews with 3 or more completed jobs that have actuals each.');
    return done(r, {
      kpis: [kpi('jobs_done', 'Jobs completed', cj.length, pj.length, 'count', 'actual', cj.length), kpi('on_time', 'Finished on or before scheduled end', onTime(cj).rate, onTime(pj).rate, 'ratio', 'actual', onTime(cj).n, `Shown only with at least ${MIN_SAMPLE} jobs`), kpi('hours_actual', 'Recorded hours on completed jobs', ch.length ? sum(ch, 'actual_hours') : null, ph.length ? sum(ph, 'actual_hours') : null, 'hours', 'actual', ch.length), kpi('hours_est', 'Estimated hours for the same jobs', ch.length ? sum(ch, 'estimated_hours') : null, ph.length ? sum(ph, 'estimated_hours') : null, 'hours', 'estimated', ch.length), kpi('rework', 'Rework hours', ch.length ? sum(ch, 'rework_hours') : null, ph.length ? sum(ph, 'rework_hours') : null, 'hours', 'actual', ch.length), kpi('incidents', 'Incidents reported', incidents(cur.from, cur.to), incidents(prev.from, prev.to), 'count', 'actual', incidents(cur.from, cur.to))],
      completed_trend: series(hoursRows, cur).map((x) => ({ key: x.key, jobs: x.value })), jobs_by_status: byStatus, time_heatmap: { basis: 'actual', sample_size: te.length, unit: 'hours', rows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], cols: Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`), values: heat, note: 'Recorded time-entry hours by weekday and start hour (UTC).' },
      crews: crews.map(({ _ot, ...x }) => x), crew_radar: radarOk,
    });
  }, { perm: 'reports:view' });

  // ------------------------------------------------------------------ ESTIMATING
  app.get('/api/v1/analytics/estimating', 'tenant', (c) => {
    const r = report(c, 'estimating', ['estimates:read']); const { t, cur, prev } = r;
    const base = `FROM estimates e JOIN estimate_versions v ON v.tenant_id=e.tenant_id AND v.estimate_id=e.id AND v.version_no=e.current_version_no WHERE e.tenant_id = ? AND e.deleted_at IS NULL AND e.is_template = 0 AND substr(e.created_at,1,10) BETWEEN ? AND ?`;
    const rows = (a: string, b: string) => app.db.all(`SELECT e.id, e.number, e.status, v.total_cost, v.selected_price, v.minimum_quote, v.health_verdict ${base} LIMIT 20000`, [t, a, b]);
    const cr = rows(cur.from, cur.to), pr = rows(prev.from, prev.to); const margin = (x: Row) => (x.selected_price > 0 ? (x.selected_price - x.total_cost) / x.selected_price : null);
    const avgM = (rs: Row[]) => { const m = rs.map(margin).filter((x): x is number => x != null); return m.length >= 3 ? m.reduce((a, b) => a + b, 0) / m.length : null; };
    const edges = [-Infinity, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, Infinity]; const lab = ['< 0%', '0–5%', '5–10%', '10–15%', '15–20%', '20–25%', '25–30%', '30–40%', '≥ 40%'];
    const hist = lab.map((label, i) => ({ label, count: cr.filter((x) => { const m = margin(x); return m != null && m >= edges[i]! && m < edges[i + 1]!; }).length }));
    const scatter = cr.filter((x) => x.selected_price > 0).slice(0, 400).map((x) => ({ id: x.id, label: x.number, x: x.total_cost, y: margin(x), size: x.selected_price, status: x.status }));
    const decided = cr.filter((x) => x.status === 'won' || x.status === 'lost'); const band = (lo: number, hi: number) => decided.filter((x) => { const m = margin(x); return m != null && m >= lo && m < hi; });
    const bands = [['< 10%', -Infinity, 0.1], ['10–20%', 0.1, 0.2], ['≥ 20%', 0.2, Infinity]].map(([label, lo, hi]) => { const b = band(lo as number, hi as number); return { label, decided: b.length, won: b.filter((x) => x.status === 'won').length, win_rate: b.length >= MIN_SAMPLE ? b.filter((x) => x.status === 'won').length / b.length : null }; });
    const verdicts = app.db.all(`SELECT v.health_verdict verdict, COUNT(*) n ${base} GROUP BY v.health_verdict`, [t, cur.from, cur.to]);
    // estimate accuracy: completed jobs with actuals that came from an estimate
    const acc = app.db.all(`SELECT j.number, j.estimated_cost est, (a.actual_labor_cost + a.actual_materials_cost + a.actual_equipment_cost + a.actual_travel_cost + a.actual_other_cost) act, a.scope_change FROM jobs j JOIN job_actuals a ON a.tenant_id=j.tenant_id AND a.job_id=j.id WHERE j.tenant_id = ? AND j.deleted_at IS NULL AND j.status = 'completed' AND j.estimated_cost > 0 AND substr(j.completed_at,1,10) BETWEEN ? AND ? LIMIT 5000`, [t, cur.from, cur.to]);
    const clean = acc.filter((x) => !x.scope_change); const mape = clean.length >= MIN_SAMPLE ? clean.reduce((s, x) => s + Math.abs(x.act - x.est) / x.est, 0) / clean.length : null; const bias = clean.length >= MIN_SAMPLE ? clean.reduce((s, x) => s + (x.act - x.est) / x.est, 0) / clean.length : null;
    if (acc.length && clean.length < MIN_SAMPLE) r.warnings.push(`Estimate accuracy withheld: ${clean.length} completed job(s) without scope changes (minimum ${MIN_SAMPLE}).`);
    const wonN = (rs: Row[]) => rs.filter((x) => x.status === 'won').length;
    return done(r, {
      kpis: [kpi('estimates', 'Estimates created', cr.length, pr.length, 'count', 'actual', cr.length), kpi('avg_margin', 'Average margin of selected price', avgM(cr), avgM(pr), 'ratio', 'estimated', cr.length, 'Engine output (price − estimated cost) ÷ price; needs at least 3 estimates'), kpi('won', 'Estimates won', wonN(cr), wonN(pr), 'count', 'actual', cr.length), kpi('mape', 'Estimate cost error (mean absolute)', mape, null, 'ratio', 'actual', clean.length, `Completed jobs without scope change; needs ${MIN_SAMPLE}`), kpi('bias', 'Estimate cost bias (actual vs estimate)', bias, null, 'ratio', 'actual', clean.length, 'Positive = jobs cost more than estimated')],
      margin_histogram: hist, margin_scatter: scatter, win_by_margin: bands, verdicts, accuracy: { sample_size: clean.length, points: clean.slice(0, 400).map((x) => ({ label: x.number, estimated: x.est, actual: x.act })) },
    });
  }, { perm: 'reports:view' });

  // ------------------------------------------------------------------ CUSTOMERS
  app.get('/api/v1/analytics/customers', 'tenant', (c) => {
    const r = report(c, 'customers', ['customers:read', 'invoices:read']); const { t, cur, prev, cur$, tf } = r;
    const rev = (a: string, b: string) => app.db.all(`SELECT i.customer_id, c.name, SUM(i.total) revenue, COUNT(*) invoices FROM invoices i JOIN customers c ON c.tenant_id=i.tenant_id AND c.id=i.customer_id WHERE i.tenant_id = ? AND i.deleted_at IS NULL AND i.status NOT IN ('void','draft') AND i.currency = ? AND i.issue_date BETWEEN ? AND ? GROUP BY i.customer_id, c.name ORDER BY revenue DESC`, [t, cur$, a, b]);
    const cr = rev(cur.from, cur.to), pr = rev(prev.from, prev.to); const total = cr.reduce((s, x) => s + x.revenue, 0); const top5 = cr.slice(0, 5).reduce((s, x) => s + x.revenue, 0);
    const prevSet = new Set(pr.map((x) => x.customer_id)); const retained = cr.filter((x) => prevSet.has(x.customer_id)).length; const retRate = pr.length >= MIN_SAMPLE ? retained / pr.length : null; if (pr.length && pr.length < MIN_SAMPLE) r.warnings.push(`Retention withheld: only ${pr.length} customers were invoiced in the previous period (minimum ${MIN_SAMPLE}).`);
    const newC = (a: string, b: string) => n('SELECT COUNT(*) x FROM customers WHERE tenant_id = ? AND deleted_at IS NULL AND substr(created_at,1,10) BETWEEN ? AND ?', [t, a, b]);
    const ltv = app.db.get(`SELECT COUNT(*) n, COALESCE(AVG(s),0) a FROM (SELECT i.customer_id, SUM(p.amount) s FROM payments p JOIN invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id WHERE p.tenant_id = ? AND p.is_test = 0 AND i.currency = ? GROUP BY i.customer_id) q`, [t, cur$])!;
    const segs = app.db.all(`SELECT COALESCE(NULLIF(c.segment,''),'Unspecified') segment, COUNT(*) customers, COALESCE(SUM(r.revenue),0) revenue FROM customers c LEFT JOIN (SELECT customer_id, SUM(total) revenue FROM invoices WHERE tenant_id = ? AND deleted_at IS NULL AND status NOT IN ('void','draft') AND currency = ? AND issue_date BETWEEN ? AND ? GROUP BY customer_id) r ON r.customer_id = c.id WHERE c.tenant_id = ? AND c.deleted_at IS NULL GROUP BY segment ORDER BY revenue DESC`, [t, cur$, cur.from, cur.to, t]);
    const newRows = app.db.all('SELECT substr(created_at,1,10) d, 1 v FROM customers WHERE tenant_id = ? AND deleted_at IS NULL AND substr(created_at,1,10) BETWEEN ? AND ?', [t, cur.from, cur.to]);
    return done(r, {
      kpis: [kpi('active', 'Customers invoiced', cr.length, pr.length, 'count', 'actual', cr.length), kpi('new', 'New customers', newC(cur.from, cur.to), newC(prev.from, prev.to), 'count', 'actual', newC(cur.from, cur.to)), kpi('retention', 'Retention of previous-period customers', retRate, null, 'ratio', 'actual', pr.length, `Customers invoiced in both periods ÷ customers invoiced in the previous period; needs ${MIN_SAMPLE}`), kpi('top5', 'Revenue share of top 5 customers', total ? top5 / total : null, null, 'ratio', 'actual', cr.length, 'Concentration risk indicator'), kpi('ltv', 'Paid revenue per paying customer (all time)', ltv.n >= 3 ? Math.round(ltv.a) : null, null, 'money', 'actual', ltv.n, 'Historical average of payments received; it is not a prediction of future value')],
      top_customers: cr.slice(0, 10).map((x) => ({ id: x.customer_id, name: x.name, revenue: x.revenue, invoices: x.invoices, share: total ? x.revenue / total : null })), segments: segs, new_customers_trend: series(newRows, cur).map((x) => ({ key: x.key, customers: x.value })),
    });
  }, { perm: 'reports:view' });

  // index of available datasets (lets the UI hide domains the caller cannot read)
  app.get('/api/v1/analytics/datasets', 'tenant', (c) => { const p = need(c, 'reports:view'); const d = (key: string, label: string, perms: string[]) => ({ key, label, available: perms.every((x) => can(p, x)), requires: perms }); return { ranges: ['today', '7d', '30d', '90d', '12m', 'custom'], minimum_sample: MIN_SAMPLE, datasets: [d('financial', 'Financial', ['invoices:read', 'payments:read']), d('sales', 'Sales', ['opportunities:read']), d('operations', 'Operations', ['jobs:read']), d('estimating', 'Estimating', ['estimates:read']), d('customers', 'Customers', ['customers:read', 'invoices:read'])] }; });
}
moduleRegistrars.push(registerAnalytics);
