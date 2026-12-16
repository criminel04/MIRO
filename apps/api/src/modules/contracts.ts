import type { App, Ctx, Principal } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { bad, conflict, forbidden, notFound, nowIso } from '../util.ts';
import { createRow, resource } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import * as E from '../../../../packages/engine/src/index.ts';

const CATS: E.CostCategory[] = ['labor', 'materials', 'fuel', 'equipment', 'travel', 'other', 'overhead', 'contingency'];

function loadContract(app: App, p: Principal, id: string): Row {
  const k = app.db.get('SELECT * FROM contracts WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, id]);
  if (!k || (p.branchId && k.branch_id && k.branch_id !== p.branchId)) throw notFound('Contract not found'); return k;
}
export function contractFigures(app: App, tenantId: string, k: Row) {
  const props = app.db.all('SELECT cp.*, p.name AS pname FROM contract_properties cp JOIN properties p ON p.tenant_id=cp.tenant_id AND p.id=cp.property_id WHERE cp.tenant_id = ? AND cp.contract_id = ? ORDER BY p.name', [tenantId, k.id]);
  const pools = app.db.all('SELECT label, amount FROM shared_cost_pools WHERE tenant_id = ? AND contract_id = ? ORDER BY label', [tenantId, k.id]);
  const sites: E.SiteDriver[] = props.map((x) => ({ id: x.property_id, name: x.pname, crewHours: x.crew_hours, area: x.area, directCost: x.annual_own_cost, customWeight: x.custom_weight ?? undefined, ownCost: x.annual_own_cost, price: x.annual_price }));
  const alloc = props.length ? E.allocateShared(sites, pools.map((x) => ({ label: x.label as string, amount: x.amount as number })), k.allocation_rule) : null;
  return { props, pools, alloc };
}

export function registerContracts(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  app.guard('contracts', (op, data) => { for (const k of ['status', 'current_scope_version', 'annual_value']) if (k in data && op === 'create') throw forbidden(`"${k}" is managed by the contract workflow`); if (op === 'update' && ('annual_value' in data || 'current_scope_version' in data)) throw forbidden('Use change orders / scope versions to change the contract value or scope'); });
  app.guard('change-orders', (op, data) => { if (op === 'create' && ('status' in data || 'approved_by' in data)) throw forbidden('Change-order approval is a separate action'); if (op === 'update' && ('status' in data || 'approved_by' in data || 'price_delta' in data || 'cost_delta' in data)) throw forbidden('Submit / approve through the change-order actions; amounts cannot be edited once created'); });

  // ---- create a multi-property contract from calculated estimates ----
  app.post('/api/v1/contracts/from-estimates', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'contracts:write'); const b = c.body ?? {}; const ids: string[] = b.estimate_ids; if (!Array.isArray(ids) || !ids.length) throw bad('estimate_ids is required');
    if (!b.number || !b.customer_id || !b.start_date || !b.term_months) throw bad('number, customer_id, start_date and term_months are required');
    const visits = Number(b.visits_per_year ?? 1); if (!Number.isInteger(visits) || visits < 1 || visits > 366) throw bad('visits_per_year must be a whole number 1..366');
    const sys = A(c); const months = Number(b.term_months); if (!Number.isInteger(months) || months < 1 || months > 360) throw bad('term_months must be 1..360');
    const end = new Date(b.start_date); end.setUTCMonth(end.getUTCMonth() + months); end.setUTCDate(end.getUTCDate() - 1); const endDate = end.toISOString().slice(0, 10);
    const ests = ids.map((id) => { const e = app.db.get('SELECT * FROM estimates WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, id]); if (!e) throw notFound('Estimate not found'); if (e.customer_id !== b.customer_id) throw bad('All estimates must belong to the contract customer'); if (!['approved', 'sent', 'won'].includes(e.status)) throw conflict(`Estimate ${e.number} is ${e.status}; it must be approved first`); return e; });
    let totalCats: E.CategoryAmounts = Object.fromEntries(CATS.map((k) => [k, 0])) as E.CategoryAmounts; let totalPrice = 0; const perProp = new Map<string, { price: number; cost: number; hours: number; area: number }>();
    for (const e of ests) {
      const ver = app.db.get('SELECT * FROM estimate_versions WHERE tenant_id = ? AND estimate_id = ? AND version_no = ?', [p.tenantId, e.id, e.current_version_no])!; const r = JSON.parse(ver.result_snapshot);
      const cats = E.categoriesFromCost(r.cost); for (const k of CATS) totalCats[k] += cats[k] * visits;
      const price = (b.price_overrides?.[e.id] ?? ver.selected_price) * visits; totalPrice += price;
      const own: { propertyId: string; totalCost: number; area: number }[] = r.perProperty; const costs = own.map((x) => x.totalCost); const shares = E.apportion(price, costs.map((x) => x || 1));
      own.forEach((x, i) => { const cur = perProp.get(x.propertyId) ?? { price: 0, cost: 0, hours: 0, area: 0 }; const prop = JSON.parse(ver.input_snapshot).properties[i]; const est = E.computeCost(prop.input);
        perProp.set(x.propertyId, { price: cur.price + shares[i]!, cost: cur.cost + x.totalCost * visits, hours: cur.hours + est.time.onsiteHours * visits, area: cur.area + x.area }); });
    }
    const k = createRow(app, sys, null, resource('contracts'), { number: b.number, customer_id: b.customer_id, estimate_id: ests[0]!.id, start_date: b.start_date, end_date: endDate, term_months: months, notice_days: b.notice_days ?? 60, renewal_date: endDate, auto_renew: b.auto_renew ? 1 : 0, price_escalator_ppm: b.price_escalator_ppm ?? 0, allocation_rule: b.allocation_rule ?? 'crew_hours', floor_margin_ppm: b.floor_margin_ppm ?? 200000, branch_id: ests[0]!.branch_id }, { silent: true });
    for (const [pid, v] of perProp) createRow(app, sys, null, resource('contract-properties'), { contract_id: k.id, property_id: pid, annual_price: v.price, annual_own_cost: v.cost, crew_hours: Math.round(v.hours * 100) / 100, area: v.area }, { silent: true });
    for (const s of b.shared_pools ?? []) createRow(app, sys, null, resource('shared-cost-pools'), { contract_id: k.id, label: s.label, amount: s.amount }, { silent: true });
    for (const [cat, g] of Object.entries(b.cost_growth_ppm ?? {})) createRow(app, sys, null, resource('cost-growth-assumptions'), { contract_id: k.id, category: cat, growth_ppm: g as number }, { silent: true });
    createRow(app, sys, null, resource('contract-scope-versions'), { contract_id: k.id, version_no: 1, summary: b.scope_summary ?? `Initial scope from estimates ${ests.map((e) => e.number).join(', ')}`, effective_from: b.start_date }, { silent: true });
    app.db.run('UPDATE contracts SET annual_value = ? WHERE tenant_id = ? AND id = ?', [totalPrice, p.tenantId, k.id]);
    audit(app, sys, 'contract.created', 'contracts', k.id, `${b.number} annual ${totalPrice}`);
    return { status: 201, body: { data: { ...k, annual_value: totalPrice }, base_cost_by_category: totalCats, visits_per_year: visits } };
  }));

  app.post('/api/v1/contracts/:id/activate', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'contracts:write'); const k = loadContract(app, p, c.params.id!); if (k.status !== 'draft') throw conflict(`Contract is ${k.status}`); if (!app.db.get('SELECT 1 FROM contract_properties WHERE tenant_id = ? AND contract_id = ?', [p.tenantId, k.id])) throw bad('A contract needs at least one property'); app.db.run('UPDATE contracts SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ['active', nowIso(), p.tenantId, k.id]); audit(app, A(c), 'contract.activated', 'contracts', k.id); app.emit(p.tenantId, 'contracts.activated', { id: k.id, number: k.number, customer_id: k.customer_id }); return { ok: true, contract_status: 'active' }; }));
  app.post('/api/v1/contracts/:id/terminate', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'contracts:write'); const k = loadContract(app, p, c.params.id!); if (!['active', 'renewal_pending'].includes(k.status)) throw conflict(`Contract is ${k.status}`); app.db.run('UPDATE contracts SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ['terminated', nowIso(), p.tenantId, k.id]); audit(app, A(c), 'contract.terminated', 'contracts', k.id, c.body?.reason ?? ''); return { ok: true, contract_status: 'terminated' }; }));

  // ---- profitability with user-selected allocation rule ----
  app.get('/api/v1/contracts/:id/profitability', 'tenant', (c) => {
    const p = c.principal!; const k = loadContract(app, p, c.params.id!); const rule = (c.query.get('rule') as E.AllocationRule | null) ?? k.allocation_rule;
    if (!['crew_hours', 'area', 'direct_cost', 'equal', 'custom'].includes(rule)) throw bad('Unknown allocation rule');
    const f = contractFigures(app, p.tenantId, { ...k, allocation_rule: rule }); if (!f.alloc) throw bad('Contract has no properties');
    return { contract: k.number, shared_pools: f.pools, ...f.alloc, rule, notes: ['Shared costs are apportioned with the largest-remainder method so allocated shares always sum exactly to each pool.'] };
  }, { perm: 'contracts:analyze' });

  // ---- multi-year projection, erosion, break-even escalator ----
  const projectionInput = (app2: App, p: Principal, k: Row, years: number, overrides: Row) => {
    const f = contractFigures(app2, p.tenantId, k); if (!f.alloc) throw bad('Contract has no properties');
    const base: E.CategoryAmounts = Object.fromEntries(CATS.map((x) => [x, 0])) as E.CategoryAmounts;
    // category split from the source estimate(s); property own costs scale to the contract's year-1 own cost
    const est = k.estimate_id ? app2.db.get('SELECT * FROM estimate_versions WHERE tenant_id = ? AND estimate_id = ? ORDER BY version_no DESC LIMIT 1', [p.tenantId, k.estimate_id]) : null;
    const ownTotal = f.props.reduce((s, x) => s + x.annual_own_cost, 0);
    if (est && ownTotal > 0) { const cats = E.categoriesFromCost(JSON.parse(est.result_snapshot).cost); const sum = CATS.reduce((s, x) => s + cats[x], 0) || 1; const shares = E.apportion(ownTotal, CATS.map((x) => cats[x] || 0).map((x) => (sum ? x : 1))); CATS.forEach((x, i) => { base[x] = shares[i]!; }); } else base.other = ownTotal;
    base.other += f.pools.reduce((s, x) => s + x.amount, 0);
    const growth: Partial<Record<E.CostCategory, number>> = {}; for (const g of app2.db.all('SELECT category, growth_ppm FROM cost_growth_assumptions WHERE tenant_id = ? AND contract_id = ?', [p.tenantId, k.id])) growth[g.category as E.CostCategory] = g.growth_ppm;
    Object.assign(growth, overrides.cost_growth_ppm ?? {});
    return { baseCost: base, basePrice: f.props.reduce((s, x) => s + x.annual_price, 0), years, priceEscalatorPpm: overrides.price_escalator_ppm ?? k.price_escalator_ppm, costGrowthPpm: growth, floorMarginPpm: overrides.floor_margin_ppm ?? k.floor_margin_ppm } as E.MultiYearInput;
  };
  app.get('/api/v1/contracts/:id/projection', 'tenant', (c) => {
    const p = c.principal!; const k = loadContract(app, p, c.params.id!); const years = Number(c.query.get('years') ?? Math.max(1, Math.ceil((k.term_months ?? 12) / 12)));
    if (!Number.isInteger(years) || years < 1 || years > 30) throw bad('years must be 1..30');
    const ov: Row = {}; if (c.query.get('escalator_ppm')) ov.price_escalator_ppm = Number(c.query.get('escalator_ppm'));
    const inp = projectionInput(app, p, k, years, ov); const proj = E.projectContract(inp); const be = E.breakEvenEscalator({ baseCost: inp.baseCost, basePrice: inp.basePrice, years, costGrowthPpm: inp.costGrowthPpm, floorMarginPpm: inp.floorMarginPpm });
    return { years, assumptions: { price_escalator_ppm: inp.priceEscalatorPpm, cost_growth_ppm: inp.costGrowthPpm, floor_margin_ppm: inp.floorMarginPpm, cost_growth_source: 'user-entered contract assumptions; none are inferred from market data' }, projection: proj, break_even_escalator: be, warnings: proj.erosionDetected ? ['Margin erosion detected: margin declines across the contract term under these assumptions.'] : [] };
  }, { perm: 'contracts:analyze' });

  app.get('/api/v1/contracts/compare', 'tenant', (c) => {
    const p = c.principal!; const ids = (c.query.get('ids') ?? '').split(',').filter(Boolean); if (ids.length < 2 || ids.length > 6) throw bad('Provide 2 to 6 contract ids');
    return { data: ids.map((id) => { const k = loadContract(app, p, id); const f = contractFigures(app, p.tenantId, k); const price = f.props.reduce((s, x) => s + x.annual_price, 0), cost = f.props.reduce((s, x) => s + x.annual_own_cost, 0) + f.pools.reduce((s, x) => s + x.amount, 0); return { id: k.id, number: k.number, status: k.status, term_months: k.term_months, annual_price: price, annual_cost: cost, annual_margin: price ? (price - cost) / price : null, escalator_ppm: k.price_escalator_ppm, properties: f.props.length }; }) };
  }, { perm: 'contracts:analyze' });

  // ---- renewals ----
  app.get('/api/v1/contracts/renewals', 'tenant', (c) => {
    const p = c.principal!; const horizon = Number(c.query.get('days') ?? 120); const today = new Date(); const out: Row[] = [];
    for (const k of app.db.all(`SELECT * FROM contracts WHERE tenant_id = ? AND deleted_at IS NULL AND status IN ('active','renewal_pending') AND end_date IS NOT NULL`, [p.tenantId])) {
      const end = new Date(k.end_date); const notice = new Date(end); notice.setUTCDate(notice.getUTCDate() - (k.notice_days ?? 0)); const daysToEnd = Math.ceil((end.getTime() - today.getTime()) / 864e5), daysToNotice = Math.ceil((notice.getTime() - today.getTime()) / 864e5);
      if (daysToEnd <= horizon) out.push({ id: k.id, number: k.number, end_date: k.end_date, notice_deadline: notice.toISOString().slice(0, 10), days_to_end: daysToEnd, days_to_notice_deadline: daysToNotice, auto_renew: !!k.auto_renew, urgency: daysToEnd < 0 ? 'expired' : daysToNotice < 0 ? 'notice_deadline_passed' : daysToNotice <= 30 ? 'notice_due_soon' : 'upcoming' });
    }
    return { data: out.sort((a, b) => a.days_to_end - b.days_to_end), horizon_days: horizon };
  }, { perm: 'contracts:read' });
  app.post('/api/v1/contracts/:id/renewal-recommendation', 'tenant', (c) => {
    const p = need(c, 'contracts:analyze'); const k = loadContract(app, p, c.params.id!); const inp = projectionInput(app, p, k, 3, {}); const proj = E.projectContract(inp); const be = E.breakEvenEscalator({ baseCost: inp.baseCost, basePrice: inp.basePrice, years: 3, costGrowthPpm: inp.costGrowthPpm, floorMarginPpm: inp.floorMarginPpm });
    const actual = app.db.get(`SELECT COALESCE(SUM(a.revenue),0) AS revenue, COALESCE(SUM(a.actual_labor_cost+a.actual_materials_cost+a.actual_equipment_cost+a.actual_travel_cost+a.actual_other_cost),0) AS cost, COUNT(*) AS jobs FROM job_actuals a JOIN jobs j ON j.tenant_id=a.tenant_id AND j.id=a.job_id WHERE a.tenant_id = ? AND j.contract_id = ?`, [p.tenantId, k.id])!;
    const recs: { action: string; reason: string }[] = [];
    if (proj.erosionDetected) recs.push({ action: 'raise_escalator', reason: `Projected margin falls by ${proj.marginErosionPts.toFixed(1)} points over 3 years; break-even escalator is ${be.escalatorPpm === null ? 'not reachable in the search range' : (be.escalatorPpm / 10000).toFixed(2) + '%'}.` });
    if (actual.jobs >= 3 && actual.revenue > 0 && (actual.revenue - actual.cost) / actual.revenue < k.floor_margin_ppm / 1e6) recs.push({ action: 'reprice_or_rescope', reason: `Actual margin on ${actual.jobs} completed jobs is below the contract floor margin.` });
    if (actual.jobs < 3) recs.push({ action: 'collect_more_data', reason: `Only ${actual.jobs} completed jobs with actuals; no actual-performance conclusion is drawn.` });
    if (!recs.some((r) => r.action !== 'collect_more_data')) recs.push({ action: 'renew_as_is', reason: 'No margin erosion detected under the entered assumptions and actuals do not fall below the floor.' });
    return { advisoryOnly: true, recommendations: recs, evidence: { projection: proj.rows, actual } };
  });

  // ---- scope versions, change orders ----
  app.post('/api/v1/contracts/:id/scope-versions', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'contracts:write'); const k = loadContract(app, p, c.params.id!); if (!c.body?.summary) throw bad('summary is required'); const no = k.current_scope_version + 1; createRow(app, A(c), null, resource('contract-scope-versions'), { contract_id: k.id, version_no: no, summary: c.body.summary, effective_from: c.body.effective_from ?? null }, { silent: true }); app.db.run('UPDATE contracts SET current_scope_version = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [no, nowIso(), p.tenantId, k.id]); return { status: 201, body: { version_no: no } }; }));
  app.post('/api/v1/change-orders/:id/submit', 'tenant', (c) => app.db.tx(() => { const p = need(c, 'change-orders:write'); const co = app.db.get('SELECT * FROM change_orders WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!co) throw notFound('Change order not found'); if (co.status !== 'draft') throw conflict(`Change order is ${co.status}`); app.db.run('UPDATE change_orders SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ['pending_approval', nowIso(), p.tenantId, co.id]); return { ok: true, change_order_status: 'pending_approval' }; }));
  const coDecide = (c: Ctx, decision: 'approved' | 'rejected') => app.db.tx(() => {
    const p = need(c, 'contracts:approve_change'); const co = app.db.get('SELECT * FROM change_orders WHERE tenant_id = ? AND id = ?', [p.tenantId, c.params.id]); if (!co) throw notFound('Change order not found'); if (co.status !== 'pending_approval') throw conflict(`Change order is ${co.status}`);
    const k = loadContract(app, p, co.contract_id); app.db.run('UPDATE change_orders SET status = ?, approved_by = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [decision, p.userId, nowIso(), p.tenantId, co.id]);
    if (decision === 'approved') { const no = k.current_scope_version + 1; createRow(app, A(c), null, resource('contract-amendments'), { contract_id: k.id, summary: `Change order ${co.number}: ${co.description} (price ${co.price_delta >= 0 ? '+' : ''}${co.price_delta}, cost ${co.cost_delta >= 0 ? '+' : ''}${co.cost_delta})`, effective_date: nowIso().slice(0, 10) }, { silent: true }); createRow(app, A(c), null, resource('contract-scope-versions'), { contract_id: k.id, version_no: no, summary: `Change order ${co.number}: ${co.description}` }, { silent: true }); app.db.run('UPDATE contracts SET current_scope_version = ?, annual_value = annual_value + ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [no, co.price_delta, nowIso(), p.tenantId, k.id]); app.db.run('INSERT INTO shared_cost_pools (id,tenant_id,contract_id,label,amount,created_at,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(tenant_id,contract_id,label) DO UPDATE SET amount = shared_cost_pools.amount + excluded.amount', [crypto.randomUUID(), p.tenantId, k.id, 'Approved change orders (cost)', co.cost_delta, nowIso(), nowIso()]); }
    audit(app, A(c), `change_order.${decision}`, 'change-orders', co.id, co.number); app.emit(p.tenantId, `change-orders.${decision}`, { id: co.id, contract_id: k.id }); return { ok: true, change_order_status: decision };
  });
  app.post('/api/v1/change-orders/:id/approve', 'tenant', (c) => coDecide(c, 'approved'));
  app.post('/api/v1/change-orders/:id/reject', 'tenant', (c) => coDecide(c, 'rejected'));

  // ---- recurring visits calendar ----
  app.post('/api/v1/contracts/:id/generate-visits', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'contracts:write'); const k = loadContract(app, p, c.params.id!); const b = c.body ?? {}; const every = { weekly: 7, biweekly: 14, monthly: 30, quarterly: 91, annual: 365 }[String(b.frequency) as 'weekly']; if (!every) throw bad('frequency must be weekly, biweekly, monthly, quarterly or annual');
    const count = Number(b.count ?? 0); if (!Number.isInteger(count) || count < 1 || count > 400) throw bad('count must be 1..400');
    const props = app.db.all('SELECT * FROM contract_properties WHERE tenant_id = ? AND contract_id = ?', [p.tenantId, k.id]); if (!props.length) throw bad('Contract has no properties');
    const start = new Date(b.from ?? k.start_date); if (Number.isNaN(start.getTime())) throw bad('from must be a date'); const created: string[] = []; const perVisitTotal = Math.round(props.reduce((s, x) => s + x.annual_price, 0) / (Number(b.visits_per_year) || count));
    for (let i = 0; i < count; i++) { const d = new Date(start); if (b.frequency === 'monthly') d.setUTCMonth(d.getUTCMonth() + i); else if (b.frequency === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3 * i); else if (b.frequency === 'annual') d.setUTCFullYear(d.getUTCFullYear() + i); else d.setUTCDate(d.getUTCDate() + every * i); const date = d.toISOString().slice(0, 10); if (k.end_date && date > k.end_date) break;
      const v = createRow(app, A(c), null, resource('contract-visits'), { contract_id: k.id, planned_date: date, scope_profile: b.scope_profile ?? null, price: perVisitTotal }, { silent: true }); created.push(v.id as string); }
    return { status: 201, body: { created: created.length, ids: created } };
  }));
}
moduleRegistrars.push(registerContracts);
