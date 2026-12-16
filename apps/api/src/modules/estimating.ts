import type { App, Ctx, Principal } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { actorOf, audit } from '../audit.ts';
import { bad, conflict, forbidden, notFound, nowIso, uuid } from '../util.ts';
import { createRow, resource, outRow } from '../crud.ts';
import { moduleRegistrars } from '../app.ts';
import * as E from '../../../../packages/engine/src/index.ts';

const RV_SETTINGS = ['area_unit', 'distance_unit', 'crew_size', 'labor_rate', 'employer_pct', 'hours_per_crew_day', 'crew_day_round_step', 'pay_travel_time', 'travel_cost_per_unit', 'travel_speed', 'mobilization_fee', 'machines', 'fuel_per_machine_hour', 'wear_per_machine_hour', 'overhead_pct', 'overhead_fixed_per_job', 'overhead_fixed_per_crew_day', 'contingency_pct', 'min_margin', 'conservative_margin', 'target_margin', 'premium_margin', 'min_job_charge', 'round_step', 'tax_rate'];

export function settingsFromRate(rv: Row, currency: string): E.Settings {
  return { currency, areaUnit: rv.area_unit, distanceUnit: rv.distance_unit, crewSize: rv.crew_size, laborRate: rv.labor_rate, employerPct: rv.employer_pct, hoursPerCrewDay: rv.hours_per_crew_day, crewDayRoundStep: rv.crew_day_round_step, payTravelTime: !!rv.pay_travel_time, travelCostPerUnit: rv.travel_cost_per_unit, travelSpeed: rv.travel_speed, mobilizationFee: rv.mobilization_fee, machines: rv.machines, fuelPerMachineHour: rv.fuel_per_machine_hour, wearPerMachineHour: rv.wear_per_machine_hour, overheadPct: rv.overhead_pct, overheadFixedPerJob: rv.overhead_fixed_per_job, overheadFixedPerCrewDay: rv.overhead_fixed_per_crew_day, contingencyPct: rv.contingency_pct, minMargin: rv.min_margin, conservativeMargin: rv.conservative_margin, targetMargin: rv.target_margin, premiumMargin: rv.premium_margin, minJobCharge: rv.min_job_charge, roundStep: rv.round_step, taxRate: rv.tax_rate };
}

export function loadLibrary(app: App, tenantId: string, rateVersionId: string) {
  const items = app.db.all('SELECT i.*, s.name AS service_name, s.unit AS service_unit FROM rate_items i JOIN services s ON s.tenant_id = i.tenant_id AND s.id = i.service_id WHERE i.tenant_id = ? AND i.rate_version_id = ? ORDER BY s.name', [tenantId, rateVersionId]);
  const library: E.LibraryService[] = []; const seen = new Set<string>();
  for (const i of items) { if (seen.has(i.service_name)) continue; seen.add(i.service_name); library.push({ name: i.service_name, unit: i.service_unit, productionRate: i.production_rate, crewOverride: i.crew_override ?? undefined, laborRateOverride: i.labor_rate_override ?? undefined, chemicalPerUnit: i.chemical_per_unit, consumablePerUnit: i.consumable_per_unit, minCharge: i.min_charge === null ? undefined : i.min_charge / 100 }); }
  const factors: E.Factors = { condition: {}, access: {}, height: {}, obstruction: {} };
  for (const f of app.db.all('SELECT dimension,label,factor FROM rate_factors WHERE tenant_id = ? AND rate_version_id = ?', [tenantId, rateVersionId])) (factors as any)[f.dimension][f.label] = f.factor;
  return { library, factors };
}

interface Built { input: E.EstimateInput; propertyId: string; label: string; lineIds: string[]; }
export function buildEstimateInputs(app: App, tenantId: string, est: Row, rv: Row, filter?: { lineIds?: Set<string> }): Built[] {
  const tenant = app.db.get('SELECT currency FROM tenants WHERE id = ?', [tenantId])!;
  const card = app.db.get('SELECT currency FROM rate_cards WHERE tenant_id = ? AND id = ?', [tenantId, rv.rate_card_id])!;
  const settings = settingsFromRate(rv, card?.currency ?? tenant.currency);
  const { library, factors } = loadLibrary(app, tenantId, rv.id);
  const props = app.db.all('SELECT ep.*, p.name AS pname FROM estimate_properties ep JOIN properties p ON p.tenant_id = ep.tenant_id AND p.id = ep.property_id WHERE ep.tenant_id = ? AND ep.estimate_id = ? ORDER BY p.name, ep.id', [tenantId, est.id]);
  const extras = app.db.all('SELECT * FROM estimate_extra_lines WHERE tenant_id = ? AND estimate_id = ? ORDER BY id', [tenantId, est.id]);
  const out: Built[] = [];
  for (const ep of props) {
    const lines = app.db.all('SELECT l.*, s.name AS service_name, s.unit AS service_unit FROM estimate_zone_lines l JOIN services s ON s.tenant_id = l.tenant_id AND s.id = l.service_id WHERE l.tenant_id = ? AND l.estimate_property_id = ? ORDER BY l.id', [tenantId, ep.id]).filter((l) => !filter?.lineIds || filter.lineIds.has(l.id));
    if (!lines.length) continue;
    const zones: E.Zone[] = lines.map((l) => ({ id: l.id, name: l.name, service: l.service_name, quantity: l.quantity, unit: l.unit ?? l.service_unit, condition: l.condition ?? undefined, access: l.access ?? undefined, height: l.height_req ?? undefined, obstruction: l.obstruction ?? undefined, waterOk: l.water_ok === null ? undefined : !!l.water_ok, setupHours: l.setup_hours, teardownHours: l.teardown_hours, additionalHours: l.additional_hours, option: l.option_name }));
    const first = out.length === 0;
    out.push({ propertyId: ep.property_id, label: ep.pname, lineIds: lines.map((l) => l.id), input: { settings, library, factors, zones, site: { distanceOneWay: ep.distance_one_way, tripsOverride: ep.trips_override ?? undefined, crewOverride: ep.crew_override ?? undefined }, extras: first ? extras.map((x) => ({ label: x.label, quantity: x.quantity, unitRate: x.unit_rate, category: x.category })) : [] } });
  }
  return out;
}

function pricingCtx(est: Row, settings: E.Settings, area: number): E.PricingContext {
  return { settings, area, manualPriceMinor: est.manual_price ?? undefined, competitorPriceMinor: est.competitor_price ?? undefined, customMarginPpm: est.custom_margin == null ? undefined : E.toPpm(est.custom_margin) };
}
function healthCtx(app: App, tenantId: string, est: Row, built: Built[], input: E.EstimateInput, selected: E.ScenarioResult, cost: E.CostResult): E.HealthContext {
  const ids = built.map((b) => b.propertyId); let done = 0, total = 0;
  for (const pid of ids) {
    const insp = app.db.get(`SELECT id FROM site_inspections WHERE tenant_id = ? AND property_id = ? ORDER BY COALESCE(inspected_at, created_at) DESC LIMIT 1`, [tenantId, pid]);
    if (!insp) { total += 1; continue; }
    for (const it of app.db.all('SELECT status FROM inspection_items WHERE tenant_id = ? AND inspection_id = ?', [tenantId, insp.id])) { total++; if (it.status === 'done' || it.status === 'na') done++; }
  }
  const tm = input.settings.targetMargin;
  let below = 0; for (const z of cost.zones) { const svc = input.library.find((l) => l.name === z.service); if (svc?.minCharge && z.included && (z.directCost / 100) / (1 - tm) < svc.minCharge) below++; }
  return { selected, checklistCompleteness: total ? done / total : 0, requiredSettingsBlank: 0, servicesBelowOwnMinimum: below, availableCrewDays: est.available_crew_days ?? undefined, travelAssumptionsEntered: built.every((b) => b.input.site.distanceOneWay > 0), equipmentAssumptionsEntered: input.settings.machines > 0 };
}

export interface Computation { cost: E.CostResult; combinedInput: E.EstimateInput; perProperty: { propertyId: string; label: string; totalCost: number; area: number; crewDays: number }[]; scenarios: Record<E.ScenarioKey, E.ScenarioResult>; selected: E.ScenarioResult; health: E.HealthReport; advice: E.BidAdvice; minimumQuote: number; breakEven: number; kpis: Record<string, number>; }

export function compute(app: App, tenantId: string, est: Row, rv: Row): { comp: Computation; built: Built[] } {
  const built = buildEstimateInputs(app, tenantId, est, rv);
  if (!built.length) throw bad('The estimate has no zone lines. Add at least one property with zones before calculating.');
  let agg: E.AggregateCost;
  try { agg = E.costProperties(built.map((b) => ({ propertyId: b.propertyId, label: b.label, input: b.input }))); }
  catch (e) { if (e instanceof E.EngineError) throw bad(`Calculation refused: ${e.message}`, { code: e.code, path: e.path }); throw e; }
  const settings = built[0]!.input.settings; const cost = agg.combined;
  const scenarios = E.buildScenarios(cost, pricingCtx(est, settings, cost.area));
  const key = est.selected_scenario as E.ScenarioKey; const selected = scenarios[key];
  if (!selected || selected.finalBid <= 0) throw bad(`Scenario "${key}" could not be priced: enter the manual price / competitor price / custom margin first (no zero price is ever assumed)`);
  const health = E.evaluateHealth(agg.combinedInput, cost, healthCtx(app, tenantId, est, built, agg.combinedInput, selected, cost));
  const advice = E.bidNoBid(agg.combinedInput, cost, selected, health, { competitorPriceMinor: est.competitor_price ?? undefined, availableCrewDays: est.available_crew_days ?? undefined });
  const hours = cost.time.totalPersonHours;
  const kpis = { costPerArea: cost.area ? cost.totalCost / cost.area : 0, costPerCrewHour: cost.time.onsiteHours ? cost.totalCost / cost.time.onsiteHours : 0, pricePerCrewHour: cost.time.onsiteHours ? selected.finalBid / cost.time.onsiteHours : 0, profitPerArea: cost.area ? selected.grossProfit / cost.area : 0, crewDays: cost.time.crewDaysRounded, personHours: hours };
  return { built, comp: { cost, combinedInput: agg.combinedInput, perProperty: agg.properties.map((p) => ({ propertyId: p.propertyId, label: p.label, totalCost: p.cost.totalCost, area: p.cost.area, crewDays: p.cost.time.crewDaysRounded })), scenarios, selected, health, advice, minimumQuote: E.minimumQuote(cost.totalCost, settings), breakEven: E.breakEvenPrice(cost.totalCost), kpis } };
}

const guardCols = (data: Row, cols: string[]) => { for (const c of cols) if (c in data) throw forbidden(`"${c}" is managed by the system`); };

function loadEstimate(app: App, p: Principal, id: string, branchCheck = true): Row {
  const e = app.db.get('SELECT * FROM estimates WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL', [p.tenantId, id]);
  if (!e || (branchCheck && p.branchId && e.branch_id && e.branch_id !== p.branchId)) throw notFound('Estimate not found');
  return e;
}
function versionRow(app: App, p: Principal, estId: string, no: number): Row {
  const v = app.db.get('SELECT * FROM estimate_versions WHERE tenant_id = ? AND estimate_id = ? AND version_no = ?', [p.tenantId, estId, no]); if (!v) throw notFound('Estimate version not found'); return v;
}

export function createRateVersion(app: App, c: Ctx, cardId: string, b: Row, p: Principal): { status: number; body: any } {
    const card = app.db.get('SELECT * FROM rate_cards WHERE tenant_id = ? AND id = ?', [p.tenantId, cardId]); if (!card) throw notFound('Rate card not found');
    const rvRes = resource('rate-versions'); const itemRes = resource('rate-items'); const facRes = resource('rate-factors');
    const next = (app.db.get('SELECT COALESCE(MAX(version_no),0) AS n FROM rate_versions WHERE tenant_id = ? AND rate_card_id = ?', [p.tenantId, card.id])!.n as number) + 1;
    const data: Row = { rate_card_id: card.id, version_no: next, effective_from: b.effective_from ?? nowIso().slice(0, 10), reason: b.reason ?? (next === 1 ? 'Initial version' : null), created_by_user: p.userId };
    for (const k of RV_SETTINGS) { if (b[k] !== undefined) data[k] = b[k]; else if (b.copy_from) { /* filled below */ } }
    let prev: Row | undefined;
    if (b.copy_from) { prev = app.db.get('SELECT * FROM rate_versions WHERE tenant_id = ? AND id = ? AND rate_card_id = ?', [p.tenantId, b.copy_from, card.id]); if (!prev) throw notFound('copy_from version not found on this card'); for (const k of RV_SETTINGS) if (data[k] === undefined) data[k] = prev[k]; }
    const sys = actorOf(p, c.ip);
    const rv = createRow(app, sys, null, rvRes, data, { silent: true });
    let items: Row[] = b.items ?? [];
    if (!b.items && prev) items = app.db.all('SELECT * FROM rate_items WHERE tenant_id = ? AND rate_version_id = ?', [p.tenantId, prev.id]).map((i) => { const { id: _i, tenant_id: _t, created_at: _c, updated_at: _u, created_by: _cb, version: _v, deleted_at: _d, ...rest } = i; return rest; });
    if (!Array.isArray(items) || !items.length) throw bad('A rate version needs at least one item');
    const seen = new Set<string>();
    for (const it of items) {
      const sid = it.service_id ?? app.db.get('SELECT id FROM services WHERE tenant_id = ? AND name = ? AND deleted_at IS NULL', [p.tenantId, it.service_name])?.id; if (!sid) throw bad(`Unknown service "${it.service_name ?? it.service_id}"`);
      if (seen.has(sid)) throw bad('Duplicate service in rate version'); seen.add(sid);
      const { service_name: _n, rate_version_id: _r, ...rest } = it; createRow(app, sys, null, itemRes, { ...rest, service_id: sid, rate_version_id: rv.id }, { silent: true });
    }
    let factors: Row[] = b.factors ?? [];
    if (!b.factors && prev) factors = app.db.all('SELECT dimension,label,factor FROM rate_factors WHERE tenant_id = ? AND rate_version_id = ?', [p.tenantId, prev.id]);
    for (const f of factors) createRow(app, sys, null, facRes, { dimension: f.dimension, label: f.label, factor: f.factor, rate_version_id: rv.id }, { silent: true });
    audit(app, sys, 'rate.version_adopted', 'rate-versions', rv.id, `${card.name} v${next}: ${data.reason ?? ''}`);
    app.emit(p.tenantId, 'rate-versions.created', rv);
    return { status: 201, body: { data: rv, items: items.length, factors: factors.length } };
}

export function registerEstimating(app: App) {
  const A = (c: Ctx) => actorOf(c.principal, c.ip);
  // ---- guards: system-managed fields can't be set through generic CRUD ----
  app.guard('estimates', (op, data, cur) => {
    guardCols(data, ['current_version_no']);
    if (op === 'create') { guardCols(data, ['status', 'lost_reason']); if (data.rate_version_id && !data.rate_card_id) throw bad('rate_card_id is required with rate_version_id'); }
    else {
      if (data.status && ['approved', 'pending_approval'].includes(data.status)) throw forbidden('Approval states are set only through the approval workflow');
      if (data.status === 'sent' && cur!.status !== 'approved' && app.db.get('SELECT 1 FROM approval_rules WHERE tenant_id = ? AND entity_type = ?', [cur!.tenant_id, 'estimate'])) throw conflict('This estimate must be approved before it is sent');
      if (cur!.status === 'pending_approval' && ('selected_scenario' in data || 'manual_price' in data || 'custom_margin' in data || 'competitor_price' in data)) throw conflict('Pricing cannot change while approval is pending');
    }
  });
  app.guard('approvals', (op) => { if (op === 'create') throw forbidden('Approvals are requested by the system'); throw forbidden('Approvals are decided only through the approve/reject actions'); });
  app.guard('rate-versions', (op) => { if (op === 'create') throw forbidden('Create rate versions with POST /rate-cards/:id/versions (atomic, versioned)'); });
  app.guard('rate-items', (op) => { if (op === 'create') throw forbidden('Rate items are created together with their version'); });
  app.guard('rate-factors', (op) => { if (op === 'create') throw forbidden('Rate factors are created together with their version'); });
  app.guard('estimate-versions', (op) => { if (op === 'create') throw forbidden('Estimate versions are produced by POST /estimates/:id/calculate'); });
  app.guard('bid-analyses', (op) => { if (op === 'create') throw forbidden('Analyses are produced by POST /estimates/:id/analyze'); });

  // ---- Rate management: new immutable version per adoption ----
  app.post('/api/v1/rate-cards/:id/versions', 'tenant', (c) => app.db.tx(() => createRateVersion(app, c, c.params.id!, c.body ?? {}, c.principal!)), { perm: 'rate-cards:write' });

  app.get('/api/v1/rate-cards/:id/compare', 'tenant', (c) => {
    const p = c.principal!; const a = Number(c.query.get('from')), b = Number(c.query.get('to')); if (!a || !b) throw bad('from and to (version numbers) are required');
    const get = (n: number) => { const v = app.db.get('SELECT * FROM rate_versions WHERE tenant_id = ? AND rate_card_id = ? AND version_no = ?', [p.tenantId, c.params.id, n]); if (!v) throw notFound(`Version ${n} not found`); return v; };
    const va = get(a), vb = get(b); const settings = RV_SETTINGS.filter((k) => va[k] !== vb[k]).map((k) => ({ field: k, from: va[k], to: vb[k] }));
    const items = (v: Row) => new Map(app.db.all('SELECT i.*, s.name AS sname FROM rate_items i JOIN services s ON s.tenant_id=i.tenant_id AND s.id=i.service_id WHERE i.tenant_id = ? AND i.rate_version_id = ?', [p.tenantId, v.id]).map((i) => [i.sname, i]));
    const ia = items(va), ib = items(vb); const changes: Row[] = [];
    for (const [n, x] of ia) { const y = ib.get(n); if (!y) changes.push({ service: n, change: 'removed' }); else for (const f of ['production_rate', 'crew_override', 'labor_rate_override', 'chemical_per_unit', 'consumable_per_unit', 'min_charge']) if (x[f] !== y[f]) changes.push({ service: n, field: f, from: x[f], to: y[f] }); }
    for (const n of ib.keys()) if (!ia.has(n)) changes.push({ service: n, change: 'added' });
    return { from: { version_no: a, effective_from: va.effective_from }, to: { version_no: b, effective_from: vb.effective_from }, settings, items: changes };
  }, { perm: 'rate-cards:read' });

  app.get('/api/v1/rate-cards/:id/export', 'tenant', (c) => {
    const p = c.principal!; const v = c.query.get('version') ? app.db.get('SELECT * FROM rate_versions WHERE tenant_id = ? AND rate_card_id = ? AND version_no = ?', [p.tenantId, c.params.id, Number(c.query.get('version'))]) : app.db.get('SELECT * FROM rate_versions WHERE tenant_id = ? AND rate_card_id = ? ORDER BY version_no DESC LIMIT 1', [p.tenantId, c.params.id]);
    if (!v) throw notFound('No rate version'); const items = app.db.all('SELECT s.name AS service_name, i.production_rate, i.crew_override, i.labor_rate_override, i.chemical_per_unit, i.consumable_per_unit, i.min_charge FROM rate_items i JOIN services s ON s.tenant_id=i.tenant_id AND s.id=i.service_id WHERE i.tenant_id = ? AND i.rate_version_id = ? ORDER BY s.name', [p.tenantId, v.id]);
    const factors = app.db.all('SELECT dimension,label,factor FROM rate_factors WHERE tenant_id = ? AND rate_version_id = ? ORDER BY dimension,label', [p.tenantId, v.id]);
    const settings: Row = {}; for (const k of RV_SETTINGS) settings[k] = v[k];
    if (c.query.get('format') === 'csv') { const q = (x: unknown) => { const s = x == null ? '' : String(x); const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe; }; const head = 'service_name,production_rate,crew_override,labor_rate_override,chemical_per_unit,consumable_per_unit,min_charge'; return { raw: [head, ...items.map((i) => [i.service_name, i.production_rate, i.crew_override, i.labor_rate_override, i.chemical_per_unit, i.consumable_per_unit, i.min_charge].map(q).join(','))].join('\n') + '\n', contentType: 'text/csv; charset=utf-8' }; }
    return { version_no: v.version_no, effective_from: v.effective_from, settings, items, factors };
  }, { perm: 'rate-cards:read' });

  // ---- Estimate calculation: immutable versions ----
  app.post('/api/v1/estimates/:id/calculate', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'estimates:calculate'); const est = loadEstimate(app, p, c.params.id!);
    if (['won', 'lost', 'cancelled'].includes(est.status)) throw conflict(`A ${est.status} estimate cannot be recalculated; duplicate it instead`);
    if (est.status === 'pending_approval') throw conflict('Approval is pending for the current version');
    let rvId = c.body?.rate_version_id ?? est.rate_version_id;
    if (!rvId && est.rate_card_id) rvId = app.db.get('SELECT id FROM rate_versions WHERE tenant_id = ? AND rate_card_id = ? AND effective_from <= ? ORDER BY effective_from DESC, version_no DESC LIMIT 1', [p.tenantId, est.rate_card_id, nowIso().slice(0, 10)])?.id;
    if (!rvId) throw bad('Select a rate card/version for the estimate first');
    const rv = app.db.get('SELECT * FROM rate_versions WHERE tenant_id = ? AND id = ?', [p.tenantId, rvId]); if (!rv) throw notFound('Rate version not found');
    const { comp, built } = compute(app, p.tenantId, est, rv);
    const no = est.current_version_no + 1;
    const snapshot = { rate_version_id: rv.id, rate_version_no: rv.version_no, scenario: { key: est.selected_scenario, manual_price: est.manual_price, competitor_price: est.competitor_price, custom_margin: est.custom_margin }, available_crew_days: est.available_crew_days, properties: built.map((b) => ({ propertyId: b.propertyId, label: b.label, lineIds: b.lineIds, input: b.input })) };
    const inputHash = E.hashInput({ snapshot, engine: E.ENGINE_VERSION });
    const result = { cost: comp.cost, perProperty: comp.perProperty, scenarios: comp.scenarios, selectedKey: est.selected_scenario, health: comp.health, advice: comp.advice, minimumQuote: comp.minimumQuote, breakEven: comp.breakEven, kpis: comp.kpis };
    const sys = A(c);
    const ver = createRow(app, sys, null, resource('estimate-versions'), { estimate_id: est.id, version_no: no, rate_version_id: rv.id, engine_version: E.ENGINE_VERSION, input_hash: inputHash, input_snapshot: snapshot, result_snapshot: result, total_cost: comp.cost.totalCost, direct_cost: comp.cost.directCost, overhead: comp.cost.overhead, contingency: comp.cost.contingency, target_price: comp.scenarios.target.finalBid, minimum_quote: comp.minimumQuote, selected_price: comp.selected.finalBid, health_verdict: comp.health.verdict, reason: c.body?.reason ?? null, created_by_user: p.userId }, { silent: true });
    // approval routing
    const rules = app.db.all(`SELECT * FROM approval_rules WHERE tenant_id = ? AND entity_type = 'estimate' AND threshold <= ? ORDER BY threshold DESC`, [p.tenantId, comp.selected.finalBid]);
    let status = est.status === 'approved' || est.status === 'sent' ? 'draft' : est.status, approval: Row | null = null;
    app.db.run('UPDATE approvals SET status = ?, decided_at = ?, note = ? WHERE tenant_id = ? AND entity_type = ? AND entity_id = ? AND status = ?', ['rejected', nowIso(), 'Superseded by a newer version', p.tenantId, 'estimate', est.id, 'pending']);
    if (rules.length) { status = 'pending_approval'; approval = createRow(app, sys, null, resource('approvals'), { entity_type: 'estimate', entity_id: est.id, requested_by: p.userId ?? 'api', amount: comp.selected.finalBid, required_role_id: rules[0]!.approver_role_id, note: `v${no}` }, { silent: true }); }
    app.db.run('UPDATE estimates SET current_version_no = ?, rate_version_id = ?, status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [no, rv.id, status, nowIso(), p.tenantId, est.id]);
    audit(app, sys, 'estimate.calculated', 'estimates', est.id, `v${no} total ${comp.cost.totalCost} price ${comp.selected.finalBid} health ${comp.health.verdict}`);
    app.emit(p.tenantId, 'estimates.calculated', { id: est.id, version_no: no, health: comp.health.verdict, selected_price: comp.selected.finalBid, margin: comp.selected.grossMargin, status, customer_id: est.customer_id });
    return { status: 201, body: { version: outRow(resource('estimate-versions'), ver), result, approval_required: !!approval, approval_id: approval?.id ?? null, estimate_status: status } };
  }));

  app.get('/api/v1/estimates/:id/versions/:no', 'tenant', (c) => { const p = c.principal!; const e = loadEstimate(app, p, c.params.id!); return { data: outRow(resource('estimate-versions'), versionRow(app, p, e.id, Number(c.params.no))) }; }, { perm: 'estimate-versions:read' });
  app.get('/api/v1/estimates/:id/explain', 'tenant', (c) => {
    const p = c.principal!; const e = loadEstimate(app, p, c.params.id!); const v = versionRow(app, p, e.id, Number(c.query.get('version') ?? e.current_version_no)); const r = JSON.parse(v.result_snapshot);
    return { version_no: v.version_no, engine_version: v.engine_version, input_hash: v.input_hash, trace: r.cost.trace, health: r.health.checks, advice: r.advice, notice: 'All figures come from the deterministic calculation engine; the trace lists each formula with its inputs.' };
  }, { perm: 'estimates:view_costs' });

  // historical recalculation: the stored snapshot must reproduce the stored result exactly
  app.get('/api/v1/estimates/:id/versions/:no/verify', 'tenant', (c) => {
    const p = c.principal!; const e = loadEstimate(app, p, c.params.id!); const v = versionRow(app, p, e.id, Number(c.params.no));
    const snap = JSON.parse(v.input_snapshot), stored = JSON.parse(v.result_snapshot);
    const agg = E.costProperties(snap.properties.map((x: any) => ({ propertyId: x.propertyId, label: x.label, input: x.input })));
    const same = agg.combined.totalCost === v.total_cost && agg.combined.directCost === v.direct_cost && agg.combined.inputHash === stored.cost.inputHash;
    return { reproducible: same, stored_total: v.total_cost, recalculated_total: agg.combined.totalCost, engine_version_stored: v.engine_version, engine_version_now: E.ENGINE_VERSION, hash_matches: E.hashInput({ snapshot: snap, engine: v.engine_version }) === v.input_hash };
  }, { perm: 'estimate-versions:read' });

  // ---- analyses (sensitivity, break-even, competitor, advice) stored immutably ----
  app.post('/api/v1/estimates/:id/analyze', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'estimates:calculate'); const e = loadEstimate(app, p, c.params.id!); if (!e.current_version_no) throw bad('Calculate the estimate first');
    const v = versionRow(app, p, e.id, e.current_version_no); const snap = JSON.parse(v.input_snapshot); const stored = JSON.parse(v.result_snapshot);
    const agg = E.costProperties(snap.properties.map((x: any) => ({ propertyId: x.propertyId, label: x.label, input: x.input }))); const input = agg.combinedInput;
    const kind = String(c.body?.kind); let payload: unknown;
    const price = stored.scenarios[stored.selectedKey].finalBid as number;
    if (kind === 'sensitivity') payload = { price, rows: E.sensitivity(input, price, c.body?.deltas_pct, c.body?.drivers) };
    else if (kind === 'breakeven') payload = { price, atMinMargin: E.breakEvenProductivity(input, price, input.settings.minMargin), atZeroMargin: E.breakEvenProductivity(input, price, 0), note: 'Bisection on the full engine; crew-day rounding makes cost a step function.' };
    else if (kind === 'competitor') { const cp = c.body?.competitor_price ?? e.competitor_price; if (!(Number(cp) > 0)) throw bad('Enter the competitor price (minor units). Competitor prices are never inferred.'); payload = E.analyzeCompetitorPrice(input, Number(cp), stored.scenarios.target.finalBid); }
    else if (kind === 'advice') payload = stored.advice;
    else throw bad('kind must be sensitivity, breakeven, competitor or advice');
    const row = createRow(app, A(c), null, resource('bid-analyses'), { estimate_version_id: v.id, kind, payload }, { silent: true });
    return { status: 201, body: { data: outRow(resource('bid-analyses'), row), payload } };
  }));

  // ---- approvals ----
  const decide = (c: Ctx, decision: 'approved' | 'rejected') => app.db.tx(() => {
    const p = need(c, 'estimates:approve'); const e = loadEstimate(app, p, c.params.id!);
    const ap = app.db.get(`SELECT * FROM approvals WHERE tenant_id = ? AND entity_type = 'estimate' AND entity_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, [p.tenantId, e.id]); if (!ap) throw conflict('No pending approval');
    if (ap.required_role_id && ap.required_role_id !== p.roleId && p.roleKey !== 'owner') throw forbidden('This approval requires a different role');
    if (ap.requested_by === p.userId && p.roleKey !== 'owner') throw forbidden('You cannot approve your own request');
    app.db.run('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, note = ?, version = version + 1 WHERE tenant_id = ? AND id = ?', [decision, p.userId, nowIso(), c.body?.note ?? null, p.tenantId, ap.id]);
    app.db.run('UPDATE estimates SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [decision === 'approved' ? 'approved' : 'draft', nowIso(), p.tenantId, e.id]);
    audit(app, actorOf(p, c.ip), `estimate.${decision}`, 'estimates', e.id, c.body?.note ?? '');
    app.emit(p.tenantId, `estimates.${decision}`, { id: e.id, customer_id: e.customer_id, number: e.number, version_no: e.current_version_no });
    return { ok: true, estimate_status: decision === 'approved' ? 'approved' : 'draft' };
  });
  app.post('/api/v1/estimates/:id/approve', 'tenant', (c) => decide(c, 'approved'));
  app.post('/api/v1/estimates/:id/reject', 'tenant', (c) => decide(c, 'rejected'));
  app.post('/api/v1/estimates/:id/auto-approve', 'tenant', (c) => app.db.tx(() => { // no rule applies → estimator can mark approved-by-policy
    const p = need(c, 'estimates:calculate'); const e = loadEstimate(app, p, c.params.id!); const v = versionRow(app, p, e.id, e.current_version_no);
    if (app.db.get(`SELECT 1 FROM approval_rules WHERE tenant_id = ? AND entity_type='estimate' AND threshold <= ?`, [p.tenantId, v.selected_price])) throw forbidden('An approval rule applies to this price');
    app.db.run('UPDATE estimates SET status = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ['approved', nowIso(), p.tenantId, e.id]); audit(app, actorOf(p, c.ip), 'estimate.approved_by_policy', 'estimates', e.id); return { ok: true };
  }));

  app.post('/api/v1/estimates/:id/duplicate', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'estimates:write'); const e = loadEstimate(app, p, c.params.id!); const sys = A(c);
    const num = c.body?.number ?? `${e.number}-COPY${Math.floor(Math.random() * 9000 + 1000)}`;
    const { id: _i, tenant_id: _t, created_at: _c, updated_at: _u, created_by: _cb, version: _v, deleted_at: _d, status: _s, current_version_no: _n, lost_reason: _l, ...rest } = e;
    const copy = createRow(app, sys, null, resource('estimates'), { ...rest, number: num, title: c.body?.title ?? `${e.title ?? e.number} (copy)`, is_template: c.body?.as_template ? 1 : 0 }, { silent: true });
    const idMap = new Map<string, string>();
    for (const ep of app.db.all('SELECT * FROM estimate_properties WHERE tenant_id = ? AND estimate_id = ?', [p.tenantId, e.id])) { const n = createRow(app, sys, null, resource('estimate-properties'), { estimate_id: copy.id, property_id: ep.property_id, distance_one_way: ep.distance_one_way, trips_override: ep.trips_override, crew_override: ep.crew_override }, { silent: true }); idMap.set(ep.id, n.id as string); }
    for (const l of app.db.all('SELECT * FROM estimate_zone_lines WHERE tenant_id = ? AND estimate_id = ?', [p.tenantId, e.id])) createRow(app, sys, null, resource('estimate-zone-lines'), { estimate_id: copy.id, estimate_property_id: idMap.get(l.estimate_property_id), zone_id: l.zone_id, name: l.name, service_id: l.service_id, quantity: l.quantity, unit: l.unit, condition: l.condition, access: l.access, height_req: l.height_req, obstruction: l.obstruction, water_ok: l.water_ok, setup_hours: l.setup_hours, teardown_hours: l.teardown_hours, additional_hours: l.additional_hours, option_name: l.option_name }, { silent: true });
    for (const x of app.db.all('SELECT * FROM estimate_extra_lines WHERE tenant_id = ? AND estimate_id = ?', [p.tenantId, e.id])) createRow(app, sys, null, resource('estimate-extra-lines'), { estimate_id: copy.id, label: x.label, category: x.category, quantity: x.quantity, unit_rate: x.unit_rate }, { silent: true });
    return { status: 201, body: { data: copy } };
  }));

  // ---- competitor price & outcome recording ----
  app.post('/api/v1/estimates/:id/outcome', 'tenant', (c) => app.db.tx(() => {
    const p = need(c, 'estimates:write'); const e = loadEstimate(app, p, c.params.id!); const outcome = c.body?.outcome; if (!['won', 'lost'].includes(outcome)) throw bad('outcome must be won or lost');
    if (outcome === 'lost' && !c.body?.reason) throw bad('A lost-deal reason is required');
    if (e.status !== 'approved' && e.status !== 'sent' && e.status !== 'draft' && e.status !== 'pending_approval') throw conflict(`Estimate is ${e.status}`);
    if (outcome === 'won' && !['approved', 'sent'].includes(e.status)) throw conflict('Only an approved or sent estimate can be marked won');
    app.db.run('UPDATE estimates SET status = ?, lost_reason = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = ?', [outcome, outcome === 'lost' ? c.body.reason : null, nowIso(), p.tenantId, e.id]);
    audit(app, actorOf(p, c.ip), `estimate.${outcome}`, 'estimates', e.id, c.body?.reason ?? ''); app.emit(p.tenantId, `estimates.${outcome}`, { id: e.id, customer_id: e.customer_id, number: e.number, version_no: e.current_version_no, reason: c.body?.reason ?? null });
    return { ok: true };
  }));
}
moduleRegistrars.push(registerEstimating);
