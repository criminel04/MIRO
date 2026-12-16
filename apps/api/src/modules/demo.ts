import type { App, Ctx, Principal } from '../core.ts';
import { need } from '../core.ts';
import type { Row } from '../db.ts';
import { audit } from '../audit.ts';
import { bad, conflict, forbidden, nowIso } from '../util.ts';
import { moduleRegistrars } from '../app.ts';
import { addMembership, createTenant } from './auth.ts';
import { purgeTenant } from './dataops.ts';

export const DEMO_NAME = 'DEMO - Brightwater Exterior Services (fictional)';
const SETTINGS = { area_unit: 'sq ft', distance_unit: 'miles', crew_size: 3, labor_rate: 28, employer_pct: 0.15, hours_per_crew_day: 8, crew_day_round_step: 0.5, pay_travel_time: 1, travel_cost_per_unit: 0.7, travel_speed: 40, mobilization_fee: 75, machines: 2, fuel_per_machine_hour: 6, wear_per_machine_hour: 4, overhead_pct: 0.1, overhead_fixed_per_job: 100, overhead_fixed_per_crew_day: 50, contingency_pct: 0.05, min_margin: 0.25, conservative_margin: 0.45, target_margin: 0.4, premium_margin: 0.5, min_job_charge: 750, round_step: 5, tax_rate: 0 };

/** Builds a fictional company through the same API paths a user would use, so every record obeys the real business rules. */
export async function seedDemo(app: App, tenantId: string, userId: string): Promise<Row> {
  const p = app.principalOf(tenantId, userId); if (!p) throw bad('Cannot act in demo workspace');
  const call = async (m: string, path: string, body: unknown = {}, ok = [200, 201]) => { const r = await app.inject(p, m, path, body); if (!ok.includes(r.status)) throw new Error(`demo seed ${m} ${path} -> ${r.status}`); return r.body; };
  const post = async (path: string, body: any = {}) => (await call('POST', path, body)); const rec = async (path: string, body: any) => (await post(path, body)).data;
  const main = app.db.get('SELECT id FROM branches WHERE tenant_id = ? ORDER BY created_at LIMIT 1', [tenantId])!.id; app.db.run(`UPDATE branches SET name = 'Northside Depot (demo)', code = 'NORTH' WHERE tenant_id = ? AND id = ?`, [tenantId, main]);
  const south = await rec('/api/v1/branches', { name: 'Southside Depot (demo)', code: 'SOUTH', country: 'US', currency: 'USD', timezone: 'UTC' });
  const emp = []; for (const [n, r, b] of [['Alex Demo', 'Crew supervisor', main], ['Sam Sample', 'Technician', main], ['Jo Placeholder', 'Technician', main], ['Riley Example', 'Crew supervisor', south.id], ['Casey Test', 'Technician', south.id], ['Morgan Fiction', 'Technician', south.id]] as const) emp.push(await rec('/api/v1/employees', { full_name: n, role_title: r, branch_id: b, hourly_cost: 2800 }));
  const crewN = await rec('/api/v1/crews', { name: 'North Crew 1', size: 3, capacity_hours_per_day: 8, branch_id: main, lead_employee_id: emp[0].id }); const crewS = await rec('/api/v1/crews', { name: 'South Crew 1', size: 3, capacity_hours_per_day: 8, branch_id: south.id, lead_employee_id: emp[3].id });
  for (const [c, es] of [[crewN, emp.slice(0, 3)], [crewS, emp.slice(3)]] as const) for (const e of es) await rec('/api/v1/crew-members', { crew_id: c.id, employee_id: e.id });
  // catalog and versioned rates
  const cat = await rec('/api/v1/service-categories', { name: 'Exterior cleaning' }); const svc: Record<string, Row> = {};
  for (const [n, u] of [['Parking lot cleaning', 'sq ft'], ['Building wash', 'sq ft'], ['Sidewalk cleaning', 'sq ft'], ['Dumpster pad', 'sq ft'], ['Garage deck cleaning', 'sq ft']] as const) svc[n] = await rec('/api/v1/services', { name: n, unit: u, category_id: cat.id });
  const card = await rec('/api/v1/rate-cards', { name: 'Standard commercial (demo)', is_default: 1 });
  const rv = (await post(`/api/v1/rate-cards/${card.id}/versions`, { ...SETTINGS, effective_from: '2026-01-01', reason: 'Demo starting values - not market data', items: [
    { service_id: svc['Parking lot cleaning']!.id, production_rate: 1800, chemical_per_unit: 0.01, consumable_per_unit: 0.002 }, { service_id: svc['Building wash']!.id, production_rate: 700, chemical_per_unit: 0.03, consumable_per_unit: 0.004, min_charge: 40000 },
    { service_id: svc['Sidewalk cleaning']!.id, production_rate: 1200, chemical_per_unit: 0.01, consumable_per_unit: 0.002 }, { service_id: svc['Dumpster pad']!.id, production_rate: 250, chemical_per_unit: 0.05, consumable_per_unit: 0.01 }, { service_id: svc['Garage deck cleaning']!.id, production_rate: 1500, chemical_per_unit: 0.012, consumable_per_unit: 0.003 }],
    factors: [{ dimension: 'condition', label: 'Light', factor: 0.9 }, { dimension: 'condition', label: 'Moderate', factor: 1 }, { dimension: 'condition', label: 'Heavy', factor: 1.35 }, { dimension: 'access', label: 'Easy', factor: 1 }, { dimension: 'access', label: 'Difficult', factor: 1.25 }, { dimension: 'height', label: 'Ground', factor: 1 }, { dimension: 'height', label: 'High', factor: 1.4 }, { dimension: 'obstruction', label: 'None', factor: 1 }, { dimension: 'obstruction', label: 'Many', factor: 1.2 }] })).data;
  // customers, properties, zones (all fictional)
  const cust: Row[] = []; for (const [n, t] of [['Maple Ridge Retail Partners', 'company'], ['Fictional Harbor Property Group', 'property_manager'], ['Example Oaks HOA', 'hoa'], ['Placeholder Logistics Park LLC', 'company'], ['Sample City Parking Authority', 'company']] as const) cust.push(await rec('/api/v1/customers', { name: n, type: t, branch_id: main, source: 'demo' }));
  const lat = 39.1, lon = -84.5; let k = 0; const prop = async (c: Row, name: string, dist: number) => rec('/api/v1/properties', { customer_id: c.id, name, address: `${4417 + k * 13} Demo Street`, city: 'Exampleville', region: 'OH', country: 'US', lat: lat + k * 0.02, lon: lon + (k++ % 3) * 0.03, distance_from_depot: dist, branch_id: main });
  const zone = (pr: Row, name: string, s: string, qty: number, o: Row = {}) => rec('/api/v1/zones', { property_id: pr.id, name, service_id: svc[s]!.id, quantity: qty, unit: 'sq ft', condition: 'Moderate', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1, ...o });
  const pMaple = await prop(cust[0]!, 'Maple Ridge Plaza', 8), pH1 = await prop(cust[1]!, 'Harbor Tower A', 12), pH2 = await prop(cust[1]!, 'Harbor Tower B', 12), pH3 = await prop(cust[1]!, 'Harbor Garage', 13), pOak = await prop(cust[2]!, 'Oaks Clubhouse', 15), pLog = await prop(cust[3]!, 'Logistics Park Yard', 25), pCity = await prop(cust[4]!, 'City Lot 4', 6);
  const Z = { maple1: await zone(pMaple, 'Main lot', 'Parking lot cleaning', 42000), maple2: await zone(pMaple, 'North facade', 'Building wash', 9000, { condition: 'Heavy', access: 'Difficult', height_req: 'High' }), h1: await zone(pH1, 'Podium and walks', 'Sidewalk cleaning', 12000), h1b: await zone(pH1, 'Tower A facade', 'Building wash', 15000, { height_req: 'High' }), h2: await zone(pH2, 'Podium and walks', 'Sidewalk cleaning', 9000), h3: await zone(pH3, 'Garage decks', 'Garage deck cleaning', 60000), oak: await zone(pOak, 'Clubhouse walks', 'Sidewalk cleaning', 6000), oak2: await zone(pOak, 'Dumpster pads', 'Dumpster pad', 800), log: await zone(pLog, 'Truck yard', 'Parking lot cleaning', 120000, { condition: 'Heavy' }), city: await zone(pCity, 'Surface lot', 'Parking lot cleaning', 30000) };
  const estimate = async (num: string, c: Row, props: [Row, number, Row[]][]) => { const e = await rec('/api/v1/estimates', { number: num, customer_id: c.id, title: `Demo estimate ${num}`, rate_card_id: card.id, rate_version_id: rv.id }); for (const [pr, d, zs] of props) { const ep = await rec('/api/v1/estimate-properties', { estimate_id: e.id, property_id: pr.id, distance_one_way: d }); for (const z of zs) await rec('/api/v1/estimate-zone-lines', { estimate_id: e.id, estimate_property_id: ep.id, zone_id: z.id, name: z.name, service_id: z.service_id, quantity: z.quantity, unit: z.unit, condition: z.condition, access: z.access, height_req: z.height_req, obstruction: z.obstruction, water_ok: z.water_ok, setup_hours: 0.5, teardown_hours: 0.5, option_name: 'Basic' }); } await post(`/api/v1/estimates/${e.id}/calculate`); return e; };
  const approve = (e: Row) => call('POST', `/api/v1/estimates/${e.id}/auto-approve`, {}, [200]);
  const e1 = await estimate('DEMO-E-001', cust[0]!, [[pMaple, 8, [Z.maple1, Z.maple2]]]); await approve(e1); await post(`/api/v1/estimates/${e1.id}/proposals`, { number: 'DEMO-P-001', terms: 'Net 30 (demo terms)' });
  const e2 = await estimate('DEMO-E-002', cust[1]!, [[pH1, 12, [Z.h1, Z.h1b]], [pH2, 12, [Z.h2]], [pH3, 13, [Z.h3]]]); await approve(e2);
  const k1 = (await post('/api/v1/contracts/from-estimates', { number: 'DEMO-K-001', customer_id: cust[1]!.id, estimate_ids: [e2.id], start_date: '2026-01-01', term_months: 36, visits_per_year: 4, cost_growth_ppm: { labor: 40000, materials: 30000, fuel: 50000, equipment: 20000, travel: 30000, overhead: 25000 }, price_escalator_ppm: 20000 })).data; await call('POST', `/api/v1/contracts/${k1.id}/activate`, {}, [200]); await call('POST', `/api/v1/contracts/${k1.id}/generate-visits`, {}, [200, 201]).catch(() => null);
  const jobScheduled = (await post(`/api/v1/estimates/${e1.id}/create-job`, {})).data[0]; const today = nowIso().slice(0, 10); await post(`/api/v1/jobs/${jobScheduled.id}/assign`, { crew_id: crewN.id, scheduled_start: `${today}T08:00:00.000Z`, scheduled_end: `${today}T16:00:00.000Z` });
  const e3 = await estimate('DEMO-E-003', cust[4]!, [[pCity, 6, [Z.city]]]); await approve(e3);
  const job = (await post(`/api/v1/estimates/${e3.id}/create-job`, {})).data[0]; await call('POST', `/api/v1/jobs/${job.id}/start`, {}, [200]); await post(`/api/v1/jobs/${job.id}/time-entries`, { hours: 16, zone_id: Z.city.id, client_op_id: 'demo-te-1' });
  await post(`/api/v1/jobs/${job.id}/actuals`, { actual_labor_cost: 310000, actual_materials_cost: 45000, actual_equipment_cost: 30000, actual_travel_cost: 15000 }); app.db.run('UPDATE work_order_tasks SET done = 1 WHERE tenant_id = ? AND work_order_id IN (SELECT id FROM work_orders WHERE tenant_id = ? AND job_id = ?)', [tenantId, tenantId, job.id]); await call('POST', `/api/v1/jobs/${job.id}/complete`, {}, [200]);
  const inv = (await post('/api/v1/invoices', { number: 'DEMO-INV-001', job_id: job.id, lines: [{ description: 'Surface lot cleaning (demo)', quantity: 1, unit_price: job.price }] })).data; await call('POST', `/api/v1/invoices/${inv.id}/send`, { due_date: '2026-12-31' }, [200]); await post('/api/v1/payments', { invoice_id: inv.id, amount: Math.floor(inv.total / 2), method: 'bank', is_test: true });
  const e4 = await estimate('DEMO-E-004', cust[3]!, [[pLog, 25, [Z.log]]]); // left unapproved: pending decision
  // CRM
  for (const [n, co, src, st, v, pc] of [['Pat Prospect', 'Fictional Mall Co', 'referral', 'qualified', 800000, 3], ['Lee Lead', 'Sample Storage Inc', 'web', 'new', 150000, 1], ['Dana Demo', 'Example Tech Park', 'cold call', 'contacted', 400000, 2]] as const) await rec('/api/v1/leads', { name: n, company: co, email: `${n.split(' ')[0]!.toLowerCase()}@example.invalid`, source: src, status: st, estimated_value: v, property_count: pc });
  const stages = app.db.all('SELECT id FROM pipeline_stages WHERE tenant_id = ? ORDER BY position', [tenantId]); const op = await rec('/api/v1/opportunities', { customer_id: cust[3]!.id, name: 'Logistics yard program', stage_id: stages[2]!.id, value: 900000, estimate_id: e4.id });
  const lost = await rec('/api/v1/opportunities', { customer_id: cust[2]!.id, name: 'HOA walks', value: 120000 }); await call('POST', `/api/v1/opportunities/${lost.id}/close`, { outcome: 'lost', lost_reason: 'price', lost_to_price: true }, [200]);
  // resources
  const sup = await rec('/api/v1/suppliers', { name: 'Fictional Supply Co', terms: 'Net 30' }); const ch = await rec('/api/v1/chemicals', { name: 'Example surface cleaner (demo product)', supplier_id: sup.id, unit: 'gal', cost_per_unit: 12.5, ppe_notes: 'Follow the manufacturer label and SDS.' });
  for (const [n, c] of [['Hot-water pressure washer', 'washer'], ['Surface cleaner 36in', 'attachment'], ['Box truck', 'vehicle']] as const) await rec('/api/v1/equipment', { name: n, category: c, fuel_cost_per_hour: 6, wear_reserve_per_hour: 4, service_every_hours: 100, next_service_hours: 100, branch_id: main });
  const wh = await rec('/api/v1/warehouses', { name: 'Northside stockroom', branch_id: main }); const it = await rec('/api/v1/inventory-items', { sku: 'DEMO-CLN-01', name: 'Example surface cleaner 5 gal', kind: 'chemical', unit: 'pail', chemical_id: ch.id, reorder_threshold: 4, cost_per_unit: 60 }); await post('/api/v1/inventory/movements', { warehouse_id: wh.id, item_id: it.id, kind: 'receipt', quantity: 10 });
  await post('/api/v1/workflows/from-template', { key: 'estimate_approved_create_job' }); await post('/api/v1/workflows/from-template', { key: 'low_stock_purchase_request' });
  await rec('/api/v1/announcements', { title: 'Welcome to the demo workspace', body: 'Everything here is fictional and can be reset at any time.' }).catch(() => null);
  for (const t of ['customers', 'properties', 'jobs', 'invoices']) app.db.run(`UPDATE ${t} SET is_demo = 1 WHERE tenant_id = ?`, [tenantId]);
  return { customers: cust.length, properties: 7, estimates: 4, contract: k1.number, job: job.number, invoice: inv.number };
}

export function registerDemo(app: App) {
  const create = async (c: Ctx) => {
    const uid = c.principal!.userId!; const t = createTenant(app, { name: DEMO_NAME, isDemo: true, plan: 'professional', trialDays: 365 }); const owner = app.db.get(`SELECT id FROM roles WHERE tenant_id = ? AND key = 'owner'`, [t.tenantId])!.id; addMembership(app, t.tenantId, uid, owner);
    try { const summary = await seedDemo(app, t.tenantId, uid); audit(app, { tenantId: t.tenantId, userId: uid, kind: 'user', ip: c.ip }, 'demo.created', 'tenants', t.tenantId, 'fictional sample data'); return { status: 201, body: { tenant_id: t.tenantId, summary, next: 'POST /api/v1/auth/switch-tenant with this tenant_id' } }; }
    catch (e) { app.db.run(`UPDATE tenants SET status = 'closed' WHERE id = ?`, [t.tenantId]); purgeTenant(app, t.tenantId, uid); throw e; }
  };
  app.post('/api/v1/demo/create', 'user', create);
  app.post('/api/v1/demo/reset', 'tenant', async (c) => {
    const p = need(c, 'demo:reset'); const t = app.db.get('SELECT * FROM tenants WHERE id = ?', [p.tenantId])!; if (!t.is_demo) throw forbidden('Only a demo workspace can be reset. Real workspaces are never reset.');
    const fresh = await create(c); app.db.run(`UPDATE tenants SET status = 'closed' WHERE id = ?`, [p.tenantId]); const purged = purgeTenant(app, p.tenantId, p.userId); return { status: 201, body: { ...fresh.body, old_workspace_rows_deleted: Object.values(purged.deleted_rows as Record<string, number>).reduce((a, b) => a + b, 0) } };
  });
}
moduleRegistrars.push(registerDemo);
