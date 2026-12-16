import type { CostLines, CostResult, EstimateInput, Settings, TimeSummary, TraceStep, ValidationIssue, Zone, ZoneFlag, ZoneResult } from './types.ts';
import { EngineError, ceilToStepFloat, decimalsFor, roundHalfUp, toMinor } from './money.ts';
import { hashInput } from './hash.ts';

export const ENGINE_VERSION = '3.0.0';
const SQFT_PER_SQM = 0.09290304; // v1.1.1 constant: 1 sq ft = 0.09290304 sq m
const M_PER_FT = 0.3048;

/** Convert a quantity between library and zone units (v1.1.1 rules). Returns 0 when units are incompatible. */
export function convertQuantity(qty: number, from: string, to: string): number {
  if (!(qty > 0) || !to) return 0;
  if (from === to) return qty;
  if (from === 'sq ft' && to === 'sq m') return qty * SQFT_PER_SQM;
  if (from === 'sq m' && to === 'sq ft') return qty / SQFT_PER_SQM;
  if (from === 'lin ft' && to === 'lin m') return qty * M_PER_FT;
  if (from === 'lin m' && to === 'lin ft') return qty / M_PER_FT;
  return 0;
}
export function areaInSettingsUnit(qty: number, from: string, to: 'sq ft' | 'sq m'): number {
  if (!(qty > 0)) return 0;
  if (from === to) return qty;
  if (from === 'sq ft' && to === 'sq m') return qty * SQFT_PER_SQM;
  if (from === 'sq m' && to === 'sq ft') return qty / SQFT_PER_SQM;
  return 0;
}

function factor(table: Record<string, number>, key: string | undefined): number {
  if (!key) return 1;
  const f = table[key];
  return typeof f === 'number' && f > 0 ? f : 1; // v1.1.1: unknown or non-positive factor behaves as 1.00
}
const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

export function validateInput(input: EstimateInput): ValidationIssue[] {
  const v: ValidationIssue[] = [];
  const s = input.settings;
  const err = (code: string, path: string, message: string) => v.push({ severity: 'error', code, path, message });
  const warn = (code: string, path: string, message: string) => v.push({ severity: 'warning', code, path, message });
  const nonneg: (keyof Settings)[] = ['crewSize','laborRate','employerPct','hoursPerCrewDay','crewDayRoundStep','travelCostPerUnit','travelSpeed','mobilizationFee','machines','fuelPerMachineHour','wearPerMachineHour','overheadPct','overheadFixedPerJob','overheadFixedPerCrewDay','contingencyPct','minJobCharge','roundStep','taxRate'];
  for (const k of nonneg) {
    const val = s[k];
    if (typeof val !== 'number' || !Number.isFinite(val)) err('MISSING_SETTING', `settings.${String(k)}`, `Setting "${String(k)}" is missing or not a number (enter 0 if you truly have no such cost).`);
    else if (val < 0) err('NEGATIVE_SETTING', `settings.${String(k)}`, `Setting "${String(k)}" must not be negative.`);
  }
  for (const k of ['minMargin','conservativeMargin','targetMargin','premiumMargin'] as const) {
    const m = s[k];
    if (typeof m !== 'number' || !Number.isFinite(m)) err('MISSING_MARGIN', `settings.${k}`, `Margin "${k}" is missing.`);
    else if (m < 0 || m >= 1) err('MARGIN_RANGE', `settings.${k}`, `Margin "${k}" must be at least 0 and below 1 (gross margin = profit / price).`);
  }
  if (!(s.hoursPerCrewDay > 0)) err('HOURS_PER_DAY', 'settings.hoursPerCrewDay', 'Working hours per crew day must be greater than zero.');
  if (!(s.crewSize > 0)) err('CREW_SIZE', 'settings.crewSize', 'Default crew size must be greater than zero.');
  if (!(s.laborRate > 0)) warn('LABOR_RATE', 'settings.laborRate', 'Labor rate is zero: labor cost would be understated.');
  try { decimalsFor(s.currency); } catch (e) { err('UNKNOWN_CURRENCY', 'settings.currency', (e as Error).message); }
  const names = new Set<string>();
  input.library.forEach((l, i) => {
    if (names.has(l.name)) err('DUPLICATE_SERVICE', `library[${i}].name`, `Duplicate service name "${l.name}".`);
    names.add(l.name);
    if (l.productionRate < 0) err('NEGATIVE_RATE', `library[${i}].productionRate`, 'Production rate must not be negative.');
  });
  const ids = new Set<string>();
  input.zones.forEach((z, i) => {
    if (ids.has(z.id)) err('DUPLICATE_ZONE', `zones[${i}].id`, `Duplicate zone id "${z.id}".`);
    ids.add(z.id);
    if (z.quantity !== null && z.quantity !== undefined && (!Number.isFinite(z.quantity) || z.quantity < 0)) err('BAD_QUANTITY', `zones[${i}].quantity`, 'Quantity must be a non-negative number.');
  });
  for (const [k, val] of Object.entries(input.multipliers ?? {})) if (!(typeof val === 'number' && val >= 0 && Number.isFinite(val))) err('BAD_MULTIPLIER', `multipliers.${k}`, 'Multiplier must be a non-negative number.');
  if (input.timeMultiplier !== undefined && !(input.timeMultiplier >= 0)) err('BAD_MULTIPLIER', 'timeMultiplier', 'Time multiplier must be non-negative.');
  if (!(input.site.distanceOneWay >= 0)) err('BAD_DISTANCE', 'site.distanceOneWay', 'One-way distance must be zero or more.');
  return v;
}

export function computeCost(input: EstimateInput): CostResult {
  const issues = validateInput(input);
  const hard = issues.filter((i) => i.severity === 'error');
  if (hard.length) throw new EngineError('INVALID_INPUT', hard[0]!.path, hard.map((h) => `${h.path}: ${h.message}`).join(' | '));

  const s = input.settings;
  const dec = decimalsFor(s.currency);
  const mul = input.multipliers ?? {};
  const mLabor = mul.labor ?? 1, mFuel = mul.fuel ?? 1, mChem = mul.chemicals ?? 1, mEquip = mul.equipment ?? 1,
        mTravel = mul.travel ?? 1, mOh = mul.overhead ?? 1, mCont = mul.contingency ?? 1, mQty = mul.quantity ?? 1;
  const tMul = input.timeMultiplier ?? 1;
  const trace: TraceStep[] = [];
  const lib = new Map(input.library.map((l) => [l.name, l]));

  const crewDefault = n(input.site.crewOverride) > 0 ? n(input.site.crewOverride) : s.crewSize;
  const zones: ZoneResult[] = [];
  let production = 0, setup = 0, teardown = 0, additional = 0, onsite = 0, personHours = 0, wagesRaw = 0, chemRaw = 0, consRaw = 0, area = 0;

  for (const z of input.zones) {
    const used = !!(z.name || z.service || (z.quantity !== null && z.quantity !== undefined));
    const flags: ZoneFlag[] = [];
    const svc = lib.get(z.service);
    if (used) {
      if (!z.service) flags.push('no_service');
      else if (!svc) flags.push('service_unknown');
      if (!(n(z.quantity) > 0)) flags.push('no_quantity');
      if (!z.unit) flags.push('no_unit');
      if (z.waterOk === false) flags.push('water_unconfirmed');
    }
    const qtyIn = used ? n(z.quantity) * mQty : 0;
    const qtyLib = svc && used ? convertQuantity(qtyIn, z.unit, svc.unit) : 0;
    if (used && svc && qtyIn > 0 && z.unit && qtyLib === 0) flags.push('unit_mismatch');
    const rate = svc && qtyLib > 0 ? n(svc.productionRate) : 0;
    if (used && svc && qtyLib > 0 && !(rate > 0)) flags.push('no_rate');
    const combined = factor(input.factors.condition, z.condition) * factor(input.factors.access, z.access) * factor(input.factors.height, z.height) * factor(input.factors.obstruction, z.obstruction);
    const prodHours = qtyLib > 0 && rate > 0 ? (qtyLib / rate) * combined * tMul : 0;
    const zSetup = used ? n(z.setupHours) : 0, zTear = used ? n(z.teardownHours) : 0, zAdd = used ? n(z.additionalHours) : 0;
    const zOnsite = used ? prodHours + zSetup + zTear + zAdd : 0;
    const crew = used ? (svc && n(svc.crewOverride) > 0 ? n(svc.crewOverride) : crewDefault) : 0;
    const ph = zOnsite * crew;
    const rateLabor = used ? (svc && n(svc.laborRateOverride) > 0 ? n(svc.laborRateOverride) : s.laborRate) * mLabor : 0;
    const wages = ph * rateLabor;
    const chem = svc ? qtyLib * n(svc.chemicalPerUnit) * mChem : 0;
    const cons = svc ? qtyLib * n(svc.consumablePerUnit) * mChem : 0;
    const zArea = used ? areaInSettingsUnit(qtyIn, z.unit, s.areaUnit) : 0;
    production += prodHours; setup += zSetup; teardown += zTear; additional += zAdd; onsite += zOnsite; personHours += ph;
    wagesRaw += wages; chemRaw += chem; consRaw += cons; area += zArea;
    zones.push({
      id: z.id, name: z.name, service: z.service, included: used, quantityLibraryUnit: qtyLib, areaSettingsUnit: zArea,
      productionRate: rate, combinedFactor: combined, productionHours: prodHours, onsiteHours: zOnsite, crewSize: crew,
      personHours: ph, laborRate: rateLabor, wages: toMinor(wages, dec), chemicals: toMinor(chem, dec), consumables: toMinor(cons, dec),
      directCost: toMinor(wages * (1 + s.employerPct) + chem + cons, dec), flags,
    });
  }

  const crewDaysDecimal = s.hoursPerCrewDay > 0 ? onsite / s.hoursPerCrewDay : 0;
  const crewDaysRounded = onsite <= 0 ? 0 : s.crewDayRoundStep > 0 ? ceilToStepFloat(crewDaysDecimal, s.crewDayRoundStep) : crewDaysDecimal;
  const trips = onsite <= 0 ? 0 : n(input.site.tripsOverride) > 0 ? n(input.site.tripsOverride) : Math.max(1, Math.ceil(Math.round(crewDaysRounded * 1e9) / 1e9));
  const roundTrip = 2 * n(input.site.distanceOneWay);
  const tPerTrip = s.travelSpeed > 0 ? roundTrip / s.travelSpeed : 0;
  const travelHours = trips * tPerTrip;
  const paidTravelPH = s.payTravelTime ? travelHours * crewDefault : 0;
  const time: TimeSummary = {
    crewSize: crewDefault, productionHours: production, setupHours: setup, teardownHours: teardown, additionalHours: additional,
    onsiteHours: onsite, crewDaysDecimal, crewDaysRounded, trips, roundTripDistance: roundTrip, travelHoursPerTrip: tPerTrip,
    travelHours, onsitePersonHours: personHours, paidTravelPersonHours: paidTravelPH, totalPersonHours: personHours + paidTravelPH,
  };

  // Cost lines: each rounded half-up to a minor unit exactly once.
  const M = (x: number) => toMinor(x, dec);
  const travelWagesRaw = paidTravelPH * s.laborRate * mLabor;
  const extra = (cat: string) => input.extras.filter((e) => e.category === cat).reduce((a, e) => a + n(e.quantity) * n(e.unitRate), 0);
  const machineHours = production * s.machines;
  const L = {
    onsiteWages: M(wagesRaw),
    paidTravelWages: M(travelWagesRaw),
    employerCosts: M((wagesRaw + travelWagesRaw) * s.employerPct),
    chemicalsLibrary: M(chemRaw),
    consumablesLibrary: M(consRaw),
    chemicalsExtra: M(extra('chemical') * mChem),
    consumablesExtra: M(extra('consumable') * mChem),
    fuel: M(machineHours * s.fuelPerMachineHour * mFuel),
    wear: M(machineHours * s.wearPerMachineHour * mEquip),
    vehicleTravel: M(trips * roundTrip * s.travelCostPerUnit * mTravel),
    mobilization: M(trips * s.mobilizationFee * mTravel),
    rental: M(extra('rental') * mEquip),
    otherDirect: M(extra('other')),
  };
  const direct = L.onsiteWages + L.paidTravelWages + L.employerCosts + L.chemicalsLibrary + L.consumablesLibrary + L.chemicalsExtra + L.consumablesExtra + L.fuel + L.wear + L.vehicleTravel + L.mobilization + L.rental + L.otherDirect;
  const ohJob = onsite > 0 ? M(s.overheadFixedPerJob * mOh) : 0;
  const ohDay = M(crewDaysRounded * s.overheadFixedPerCrewDay * mOh);
  const ohPct = M((direct / 10 ** dec) * s.overheadPct * mOh);
  const contingency = M((direct / 10 ** dec) * s.contingencyPct * mCont);
  const lines: CostLines = { ...L, overheadFixedJob: ohJob, overheadFixedDay: ohDay, overheadPct: ohPct, contingency };
  const overhead = ohJob + ohDay + ohPct;
  const total = direct + overhead + contingency;

  trace.push(
    { id: 'time.onsite', label: 'On-site time', formula: 'sum over zones of (qty / production rate x combined factor x time multiplier) + setup + teardown + additional', inputs: { zones: zones.filter((z) => z.included).length, timeMultiplier: tMul }, result: onsite, unit: 'crew-hours' },
    { id: 'time.crewDays', label: 'Crew days (rounded)', formula: 'CEILING(ROUND(onsite / hoursPerCrewDay, 6), step)', inputs: { onsite, hoursPerCrewDay: s.hoursPerCrewDay, step: s.crewDayRoundStep }, result: crewDaysRounded, unit: 'days' },
    { id: 'time.trips', label: 'Site trips', formula: 'override, else MAX(1, ROUNDUP(crew days, 0))', inputs: { crewDaysRounded, override: n(input.site.tripsOverride) }, result: trips },
    { id: 'cost.direct', label: 'Total direct cost', formula: 'wages + travel wages + employer costs + chemicals + consumables + fuel + wear + vehicle + mobilization + rental + other', inputs: { ...L }, result: direct, unit: 'minor units' },
    { id: 'cost.overhead', label: 'Overhead', formula: 'fixed per job + fixed per crew day x days + overhead% x direct', inputs: { ohJob, ohDay, ohPct }, result: overhead, unit: 'minor units' },
    { id: 'cost.contingency', label: 'Contingency', formula: 'contingency% x direct', inputs: { direct, pct: s.contingencyPct }, result: contingency, unit: 'minor units' },
    { id: 'cost.total', label: 'Total estimated job cost', formula: 'direct + overhead + contingency', inputs: { direct, overhead, contingency }, result: total, unit: 'minor units' },
  );

  return {
    engineVersion: ENGINE_VERSION, inputHash: hashInput({ ...input, engineVersion: ENGINE_VERSION }), currency: s.currency, zones, time, lines,
    directCost: direct, overhead, contingency, totalCost: total, area, validation: issues, trace,
  };
}

export { roundHalfUp };
