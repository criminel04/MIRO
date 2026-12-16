import type { App, Ctx, Principal } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { bad, conflict, forbidden, notFound, nowIso } from '../util.ts';
import { createRow, resource } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import { createRateVersion } from './estimating.ts';
import * as E from '../../../../packages/engine/src/index.ts';

const COST_COLS = ['actual_labor_cost', 'actual_materials_cost', 'actual_equipment_cost', 'actual_travel_cost', 'actual_other_cost'];
function loadJob(app: App, p: Principal, id: string): Row {
  const j = app.db.get('SELECT * FROM jobs WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, id]);
  if (!j || (p.branchId && j.branch_id && j.branch_id !== p.branchId)) throw notFound('Job not found'); return j;
}
export function jobFigures(app: App, tenantId: string, j: Row) {
  const a = app.db.get('SELECT * FROM job_actuals WHERE tenant_id = ? AND job_id = ?', [tenantId, j.id]);
  const inv = app.db.get(`SELECT COALESCE(SUM(total),0) AS invoiced FROM invoices WHERE tenant_id = ? AND job_id = ? AND status != 'void' AND deleted_at IS NULL`, [tenantId, j.id])!;
  const paid = app.db.get(`SELECT COALESCE(SUM(p.amount),0) AS paid FROM payments p JOIN invoices i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id WHERE p.tenant_id = ? AND i.job_id = ? AND i.status != 'void'`, [tenantId, j.id])!;
  const expenses = app.db.get('SELECT COALESCE(SUM(amount),0) AS x FROM expenses WHERE tenant_id = ? AND job_id = ?', [tenantId, j.id])!.x as number;
  const actualCost = a ? COST_COLS.reduce((s, k) => s + (a[k] as number), 0) + expenses : null;
  return { a, invoiced: inv.invoiced as number, paid: paid.paid as number, actualCost, expenses };
}

export function observations(app: App, tenantId: string): { obs: E.Observation[]; names: Map<string, string> } {
  const rows = app.db.all(`SELECT z.*, s.name AS service_name, a.valid_for_learning, a.scope_change, a.rework_hours, a.exclusion_reason AS job_excl FROM job_zone_actuals z JOIN jobs j ON j.tenant_id=z.tenant_id AND j.id=z.job_id AND j.status='completed' JOIN job_actuals a ON a.tenant_id=z.tenant_id AND a.job_id=z.job_id LEFT JOIN services s ON s.tenant_id=z.tenant_id AND s.id=z.service_id WHERE z.tenant_id = ?`, [tenantId]);
  const names = new Map<string, string>(); const obs: E.Observation[] = [];
  for (const r of rows) {
    if (!r.service_name) continue; const bucket = `${r.service_name}|${r.surface_type ?? '-'}|${r.condition ?? '-'}`; names.set(bucket, r.service_name);
    let excluded = !!r.excluded, reason = r.exclusion_reason as string | undefined;
    if (!excluded && !r.valid_for_learning) { excluded = true; reason = r.job_excl ?? 'job flagged not valid for learning'; }
    if (!excluded && r.scope_change) { excluded = true; reason = 'scope changed during the job'; }
    if (!excluded && !(r.actual_hours > 0)) { excluded = true; reason = 'no zone-level time recorded'; }
    if (!excluded && !(r.estimated_hours > 0)) { excluded = true; reason = 'no estimated hours'; }
    obs.push({ jobId: r.job_id, bucket, estimatedHours: r.estimated_hours, actualHours: r.actual_hours, excluded, excludedReason: reason });
  }
  return { obs, names };
}

export function registerOperations(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  app.guard('jobs', (op, data) => { for (const k of ['status', 'completed_at']) if (k in data) throw forbidden(`"${k}" changes through job actions (start/complete/hold/cancel)`); });
  app.guard('job-actuals', (op) => { if (op !== 'update' && op !== 'create') return; throw forbidden('Record actuals with POST /jobs/:id/actuals'); });

  app.post('/api/v1/estimates/:id/create-job', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'jobs:write'); const est = app.db.get('SELECT * FROM estimates WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, c.params.id]); if (!est) throw notFound('Estimate not found');
    if (!['approved', 'sent', 'won'].includes(est.status)) throw conflict(`Estimate is ${est.status}; it must be approved or won first`);
    if (app.db.get('SELECT 1 FROM jobs WHERE tenant_id = ? AND estimate_id = ? AND deleted_at IS NULL', [p.tenantId, est.id]) && !c.body?.allow_additional) throw conflict('Jobs already exist for this estimate (pass allow_additional to create more)');
    const ver = app.db.get('SELECT * FROM estimate_versions WHERE tenant_id = ? AND estimate_id = ? AND version_no = ?', [p.tenantId, est.id, est.current_version_no])!; const r = JSON.parse(ver.result_snapshot); const snap = JSON.parse(ver.input_snapshot);
    const per: { propertyId: string; label: string; totalCost: number }[] = r.perProperty; const prices = E.apportion(ver.selected_price, per.map((x) => x.totalCost || 1)); const sys = A(c); const out: Row[] = [];
    per.forEach((pp, i) => {
      const input = snap.properties[i].input as E.EstimateInput; const cost = E.computeCost(input); const num = `${c.body?.number_prefix ?? 'J'}-${est.number}${per.length > 1 ? '-' + (i + 1) : ''}`;
      const job = createRow(app, sys, null, resource('jobs'), { number: num, customer_id: est.customer_id, property_id: pp.propertyId, estimate_id: est.id, scheduled_start: c.body?.scheduled_start ?? null, scheduled_end: c.body?.scheduled_end ?? null, crew_id: c.body?.crew_id ?? null, branch_id: est.branch_id, estimated_hours: Math.round(cost.time.onsitePersonHours * 100) / 100, estimated_cost: pp.totalCost, price: prices[i]! } as Row, { silent: true });
      const wo = createRow(app, sys, null, resource('work-orders'), { job_id: job.id, number: `WO-${num}`, instructions: c.body?.instructions ?? null }, { silent: true });
      snap.properties[i].lineIds.forEach((lineId: string, zi: number) => {
        const line = app.db.get('SELECT l.*, z.surface_type FROM estimate_zone_lines l LEFT JOIN zones z ON z.tenant_id=l.tenant_id AND z.id=l.zone_id WHERE l.tenant_id = ? AND l.id = ?', [p.tenantId, lineId])!; const zr = cost.zones[zi]!;
        createRow(app, sys, null, resource('work-order-tasks'), { work_order_id: wo.id, zone_id: line.zone_id, description: `${line.name}: ${zr.service}${line.quantity ? ` (${line.quantity} ${line.unit ?? ''})` : ''}`, position: zi }, { silent: true });
        createRow(app, sys, null, resource('job-zone-actuals'), { job_id: job.id, zone_id: line.zone_id, service_id: line.service_id, surface_type: line.surface_type ?? null, condition: line.condition ?? null, estimated_hours: Math.round(zr.personHours * 1000) / 1000, actual_hours: 0, quantity: line.quantity }, { silent: true });
      });
      out.push(job); app.emit(p.tenantId, 'jobs.created', { id: job.id, number: num, customer_id: est.customer_id });
    });
    app.db.run(`UPDATE estimates SET status = 'won', version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ? AND status IN ('approved','sent')`, [nowIso(), p.tenantId, est.id]);
    return { status: 201, body: { data: out } };
  }));

  const transition = (name: string, from: string[], to: string, perm: string) => app.post(`/api/v1/jobs/:id/${name}`, 'tenant', (c) => app.db.tx(() => {
    const p = need(c, perm); const j = loadJob(app, p, c.params.id!); if (!from.includes(j.status)) throw conflict(`Job is ${j.status}; expected ${from.join(' or ')}`);
    if (name === 'complete') { const f = jobFigures(app, p.tenantId, j); if (!f.a) throw conflict('Record actuals before completing the job'); if (app.db.get(`SELECT 1 FROM work_order_tasks t JOIN work_orders w ON w.tenant_id=t.tenant_id AND w.id=t.work_order_id WHERE t.tenant_id = ? AND w.job_id = ? AND t.done = 0`, [p.tenantId, j.id]) && !c.body?.force_incomplete_tasks) throw conflict('Some checklist tasks are not done (pass force_incomplete_tasks to override and record the reason)'); }
    app.db.run(`UPDATE jobs SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`, [to, to, nowIso(), nowIso(), p.tenantId, j.id]);
    audit(app, A(c), `job.${name}`, 'jobs', j.id, c.body?.reason ?? ''); app.emit(p.tenantId, `jobs.${to === 'completed' ? 'completed' : name}`, { id: j.id, number: j.number, customer_id: j.customer_id, contract_id: j.contract_id });
    return { ok: true, job_status: to };
  }));
  transition('start', ['scheduled', 'on_hold'], 'in_progress', 'jobs:write'); transition('hold', ['scheduled', 'in_progress'], 'on_hold', 'jobs:write'); transition('cancel', ['scheduled', 'in_progress', 'on_hold'], 'cancelled', 'jobs:write'); transition('complete', ['in_progress'], 'completed', 'jobs:complete');

  app.post('/api/v1/jobs/:id/time-entries', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'time-entries:write'); const j = loadJob(app, p, c.params.id!); const b = c.body ?? {};
    if (j.status === 'completed' || j.status === 'cancelled') throw conflict(`Job is ${j.status}`);
    const hours = Number(b.hours); if (!(hours > 0 && hours <= 24)) throw bad('hours must be > 0 and <= 24');
    if (b.client_op_id) { const ex = app.db.get('SELECT * FROM time_entries WHERE tenant_id = ? AND job_id = ? AND client_op_id = ?', [p.tenantId, j.id, b.client_op_id]); if (ex) return { status: 200, body: { data: ex, duplicate: true } }; }
    const row = createRow(app, A(c), p, resource('time-entries'), { job_id: j.id, zone_id: b.zone_id ?? null, employee_id: b.employee_id ?? null, started_at: b.started_at ?? null, ended_at: b.ended_at ?? null, hours, source: b.source ?? 'manual', note: b.note ?? null, client_op_id: b.client_op_id ?? null }, { silent: true });
    return { status: 201, body: { data: row } };
  }));

  app.post('/api/v1/jobs/:id/actuals', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'job-actuals:write'); const j = loadJob(app, p, c.params.id!); const b = c.body ?? {}; if (j.status === 'cancelled') throw conflict('Job is cancelled');
    const t = app.db.get('SELECT COALESCE(SUM(hours),0) AS h FROM time_entries WHERE tenant_id = ? AND job_id = ?', [p.tenantId, j.id])!.h as number; const hours = b.actual_hours ?? t; if (!(Number(hours) >= 0)) throw bad('actual_hours must be a number >= 0');
    const vals: Row = { actual_hours: Number(hours), weather_note: b.weather_note ?? null, scope_change: b.scope_change ? 1 : 0, rework_hours: b.rework_hours ?? 0, crew_size: b.crew_size ?? null, valid_for_learning: b.valid_for_learning === false ? 0 : 1, exclusion_reason: b.exclusion_reason ?? null, revenue: b.revenue ?? 0 };
    for (const k of COST_COLS) { const v = b[k] ?? 0; if (!Number.isSafeInteger(v) || v < 0) throw bad(`${k} must be a non-negative whole number of minor units`); vals[k] = v; }
    if (!vals.valid_for_learning && !vals.exclusion_reason) throw bad('exclusion_reason is required when excluding a job from learning');
    const cols = Object.keys(vals); const ex = app.db.get('SELECT id FROM job_actuals WHERE tenant_id = ? AND job_id = ?', [p.tenantId, j.id]);
    if (ex) app.db.run(`UPDATE job_actuals SET ${cols.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?`, [...Object.values(vals), nowIso(), p.tenantId, ex.id]);
    else app.db.run(`INSERT INTO job_actuals (id,tenant_id,job_id,${cols.join(',')},created_at,updated_at,created_by) VALUES (?,?,?,${cols.map(() => '?').join(',')},?,?,?)`, [crypto.randomUUID(), p.tenantId, j.id, ...Object.values(vals), nowIso(), nowIso(), p.userId]);
    // zone-level hours come only from zone-tagged time entries (never apportioned or invented)
    for (const z of app.db.all('SELECT * FROM job_zone_actuals WHERE tenant_id = ? AND job_id = ?', [p.tenantId, j.id])) {
      const zh = app.db.get('SELECT COALESCE(SUM(hours),0) AS h FROM time_entries WHERE tenant_id = ? AND job_id = ? AND zone_id = ?', [p.tenantId, j.id, z.zone_id])!.h as number; const ov = (b.zones ?? []).find((x: Row) => x.id === z.id) ?? {};
      app.db.run('UPDATE job_zone_actuals SET actual_hours = ?, excluded = ?, exclusion_reason = ?, quantity = COALESCE(?, quantity), version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [ov.actual_hours ?? zh, ov.excluded ? 1 : z.excluded, ov.exclusion_reason ?? z.exclusion_reason, ov.quantity ?? null, nowIso(), p.tenantId, z.id]);
    }
    audit(app, A(c), 'job.actuals_recorded', 'jobs', j.id, `hours ${hours}`); return { status: 201, body: { ok: true, actual_hours: Number(hours), from_time_entries: b.actual_hours === undefined } };
  }));

  app.get('/api/v1/jobs/:id/profitability', 'tenant', (c) => {
    const p = need(c, 'finance:view_profit'); const j = loadJob(app, p, c.params.id!); const f = jobFigures(app, p.tenantId, j); if (!f.a) return { job: j.number, status: 'no_actuals', message: 'Actuals have not been recorded; no profitability is computed.' };
    const revenue = f.invoiced || f.a.revenue || 0; const profit = revenue - (f.actualCost ?? 0); const estProfit = j.price - j.estimated_cost;
    const { obs } = observations(app, p.tenantId); const mine = obs.filter((o) => o.jobId === j.id); const eligible = mine.filter((o) => !o.excluded);
    return { job: j.number, price: j.price, revenue_basis: f.invoiced ? 'invoiced' : 'entered revenue', revenue, estimated_cost: j.estimated_cost, actual_cost: f.actualCost, estimated_profit: estProfit, actual_profit: profit, actual_margin: revenue ? profit / revenue : null, estimated_margin: j.price ? estProfit / j.price : null, estimated_hours: j.estimated_hours, actual_hours: f.a.actual_hours, hours_variance_pct: j.estimated_hours ? (f.a.actual_hours - j.estimated_hours) / j.estimated_hours : null, learning: { eligible_zones: eligible.length, excluded_zones: mine.length - eligible.length, reasons: [...new Set(mine.filter((o) => o.excluded).map((o) => o.excludedReason))] }, paid: f.paid };
  });

  // ---- production learning: suggestions are proposals; adoption creates a NEW rate version ----
  app.get('/api/v1/learning/analysis', 'tenant', (c) => {
    const p = need(c, 'job-actuals:read'); const { obs } = observations(app, p.tenantId); const policy = { minSamples: Number(c.query.get('min_samples') ?? E.DEFAULT_POLICY.minSamples), minDistinctJobs: Number(c.query.get('min_jobs') ?? E.DEFAULT_POLICY.minDistinctJobs) };
    return { policy, policy_note: 'Thresholds are owner-configurable assumptions, not industry benchmarks.', buckets: E.analyzeBuckets(obs, policy) };
  });
  const suggestionFor = (p: Principal, bucket: string, cardId: string) => {
    const { obs } = observations(app, p.tenantId); const stat = E.analyzeBuckets(obs).find((x) => x.bucket === bucket); if (!stat) throw notFound('No observations for this bucket'); if (stat.status !== 'ready') return { stat, suggestion: null as E.RateSuggestion | null, version: null as Row | null };
    const serviceName = bucket.split('|')[0]!; const rv = app.db.get('SELECT * FROM rate_versions WHERE tenant_id = ? AND rate_card_id = ? ORDER BY version_no DESC LIMIT 1', [p.tenantId, cardId]); if (!rv) throw notFound('Rate card has no versions');
    const item = app.db.get('SELECT i.* FROM rate_items i JOIN services s ON s.tenant_id=i.tenant_id AND s.id=i.service_id WHERE i.tenant_id = ? AND i.rate_version_id = ? AND s.name = ?', [p.tenantId, rv.id, serviceName]); if (!item) throw bad(`Service "${serviceName}" is not in the latest rate version`);
    // margin impact is measured on the most recent calculated estimate that used this service
    const ver = app.db.get(`SELECT v.* FROM estimate_versions v WHERE v.tenant_id = ? AND v.input_snapshot LIKE ? ORDER BY v.created_at DESC LIMIT 1`, [p.tenantId, `%${serviceName.replace(/[%_]/g, '')}%`]);
    let suggestion: E.RateSuggestion | null = null;
    if (ver) { const snap = JSON.parse(ver.input_snapshot); const agg = E.costProperties(snap.properties.map((x: any) => ({ propertyId: x.propertyId, label: x.label, input: x.input }))); suggestion = E.suggestRate(agg.combinedInput, serviceName, stat); }
    if (!suggestion) suggestion = { service: serviceName, currentRate: item.production_rate, suggestedRate: Math.round((item.production_rate / stat.median!) * 100) / 100, medianRatio: stat.median!, marginImpact: { costBefore: 0, costAfter: 0, costDelta: 0 }, stats: stat };
    return { stat, suggestion, version: rv };
  };
  app.get('/api/v1/learning/suggestions', 'tenant', (c) => { const p = need(c, 'job-actuals:read'); const bucket = c.query.get('bucket'), card = c.query.get('rate_card_id'); if (!bucket || !card) throw bad('bucket and rate_card_id are required'); const r = suggestionFor(p, bucket, card); return { bucket, status: r.stat.status, stats: r.stat, suggestion: r.suggestion, message: r.suggestion ? 'Proposal only. Nothing changes until it is adopted as a new rate version.' : 'Insufficient data: no suggestion is produced.' }; });
  app.post('/api/v1/learning/adopt', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'learning:adopt'); const { bucket, rate_card_id: card } = c.body ?? {}; if (!bucket || !card) throw bad('bucket and rate_card_id are required');
    const r = suggestionFor(p, bucket, card); if (!r.suggestion || !r.version) throw conflict('Insufficient data: this bucket does not meet the learning gate');
    const items = app.db.all('SELECT i.*, s.name AS sname FROM rate_items i JOIN services s ON s.tenant_id=i.tenant_id AND s.id=i.service_id WHERE i.tenant_id = ? AND i.rate_version_id = ?', [p.tenantId, r.version.id]).map((i) => { const { id: _i, tenant_id: _t, created_at: _c, updated_at: _u, created_by: _cb, version: _v, deleted_at: _d, rate_version_id: _r, sname, ...rest } = i; return sname === r.suggestion!.service ? { ...rest, production_rate: r.suggestion!.suggestedRate } : rest; });
    const reason = `Production-learning adoption for ${bucket}: median actual/estimated hours ${r.stat.median!.toFixed(3)} over ${r.stat.validSamples} samples from ${r.stat.distinctJobs} jobs (${r.suggestion.currentRate} -> ${r.suggestion.suggestedRate}).`;
    const res = createRateVersion(app, c, card, { copy_from: r.version.id, items, reason }, p); audit(app, A(c), 'learning.adopted', 'rate-versions', res.body.data.id, reason);
    return { status: 201, body: { ...res.body, adopted: r.suggestion, source_jobs: r.stat.sourceJobs } };
  }));
}
moduleRegistrars.push(registerOperations);
