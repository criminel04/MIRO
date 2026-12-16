import type { Client } from './helpers.ts';
export const SETTINGS = { area_unit: 'sq ft', distance_unit: 'miles', crew_size: 3, labor_rate: 28, employer_pct: 0.15, hours_per_crew_day: 8, crew_day_round_step: 0.5, pay_travel_time: 1, travel_cost_per_unit: 0.7, travel_speed: 40, mobilization_fee: 75, machines: 2, fuel_per_machine_hour: 6, wear_per_machine_hour: 4, overhead_pct: 0.1, overhead_fixed_per_job: 100, overhead_fixed_per_crew_day: 50, contingency_pct: 0.05, min_margin: 0.25, conservative_margin: 0.45, target_margin: 0.4, premium_margin: 0.5, min_job_charge: 750, round_step: 5, tax_rate: 0 };
export async function ok<T = any>(r: Promise<{ status: number; json: any }>, status = 201): Promise<T> { const x = await r; if (x.status !== status) throw new Error(`expected ${status} got ${x.status}: ${JSON.stringify(x.json)}`); return x.json; }
export async function seedCommercial(A: Client, tag = '') {
  const customer = (await ok(A.post('/api/v1/customers', { name: 'Harbor View Property Group' + tag, type: 'company' }))).data;
  const cat = (await ok(A.post('/api/v1/service-categories', { name: 'Exterior' + tag }))).data;
  const svc: Record<string, any> = {};
  for (const [name, unit] of [['Parking lot cleaning', 'sq ft'], ['Building wash', 'sq ft'], ['Sidewalk cleaning', 'sq ft'], ['Dumpster pad', 'sq ft']] as const) svc[name] = (await ok(A.post('/api/v1/services', { name: name + tag, unit, category_id: cat.id }))).data;
  const card = (await ok(A.post('/api/v1/rate-cards', { name: 'Standard' + tag, is_default: 1 }))).data;
  const rv = await ok(A.post(`/api/v1/rate-cards/${card.id}/versions`, { ...SETTINGS, effective_from: '2026-01-01', reason: 'Initial', items: [
    { service_id: svc['Parking lot cleaning'].id, production_rate: 1800, chemical_per_unit: 0.01, consumable_per_unit: 0.002 },
    { service_id: svc['Building wash'].id, production_rate: 700, chemical_per_unit: 0.03, consumable_per_unit: 0.004, min_charge: 40000 },
    { service_id: svc['Sidewalk cleaning'].id, production_rate: 1200, chemical_per_unit: 0.01, consumable_per_unit: 0.002 },
    { service_id: svc['Dumpster pad'].id, production_rate: 250, chemical_per_unit: 0.05, consumable_per_unit: 0.01 }],
    factors: [{ dimension: 'condition', label: 'Light', factor: 0.9 }, { dimension: 'condition', label: 'Moderate', factor: 1 }, { dimension: 'condition', label: 'Heavy', factor: 1.35 }, { dimension: 'access', label: 'Easy', factor: 1 }, { dimension: 'access', label: 'Difficult', factor: 1.25 }, { dimension: 'height', label: 'Ground', factor: 1 }, { dimension: 'height', label: 'High', factor: 1.4 }, { dimension: 'obstruction', label: 'None', factor: 1 }, { dimension: 'obstruction', label: 'Many', factor: 1.2 }] }));
  const prop = async (name: string) => (await ok(A.post('/api/v1/properties', { customer_id: customer.id, name, address: '1 Test Way', city: 'Springfield', distance_from_depot: 12 }))).data;
  const p1 = await prop('Harbor View Plaza' + tag);
  const zone = async (property: any, name: string, service: string, qty: number, extra: Record<string, unknown> = {}) => (await ok(A.post('/api/v1/zones', { property_id: property.id, name, service_id: svc[service].id, quantity: qty, unit: 'sq ft', ...extra }))).data;
  const z1 = await zone(p1, 'Main lot', 'Parking lot cleaning', 42000, { condition: 'Moderate', access: 'Easy', height_req: 'Ground', obstruction: 'None', water_ok: 1 });
  const z2 = await zone(p1, 'North facade', 'Building wash', 9000, { condition: 'Heavy', access: 'Difficult', height_req: 'High', obstruction: 'None', water_ok: 1 });
  return { customer, svc, card, rv: rv.data, p1, z1, z2, prop, zone };
}
export async function makeEstimate(A: Client, s: Awaited<ReturnType<typeof seedCommercial>>, number: string, props: { property: any; distance: number; zones: { zone: any; option?: string; setup?: number }[] }[], extra: Record<string, unknown> = {}) {
  const est = (await ok(A.post('/api/v1/estimates', { number, customer_id: s.customer.id, title: 'Estimate ' + number, rate_card_id: s.card.id, ...extra }))).data;
  const lines: any[] = [];
  for (const pr of props) {
    const ep = (await ok(A.post('/api/v1/estimate-properties', { estimate_id: est.id, property_id: pr.property.id, distance_one_way: pr.distance }))).data;
    for (const z of pr.zones) lines.push((await ok(A.post('/api/v1/estimate-zone-lines', { estimate_id: est.id, estimate_property_id: ep.id, zone_id: z.zone.id, name: z.zone.name, service_id: z.zone.service_id, quantity: z.zone.quantity, unit: z.zone.unit, condition: z.zone.condition, access: z.zone.access, height_req: z.zone.height_req, obstruction: z.zone.obstruction, water_ok: z.zone.water_ok, setup_hours: z.setup ?? 0.5, teardown_hours: 0.5, option_name: z.option ?? 'Basic' }))).data);
  }
  return { est, lines };
}
