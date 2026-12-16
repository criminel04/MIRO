import type { EstimateInput } from '../src/index.ts';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const pick = <T,>(r: () => number, a: T[]): T => a[Math.floor(r() * a.length)]!;
export const between = (r: () => number, lo: number, hi: number) => lo + r() * (hi - lo);

export function baseInput(): EstimateInput {
  return {
    settings: { currency: 'USD', areaUnit: 'sq ft', distanceUnit: 'miles', crewSize: 2, laborRate: 22, employerPct: 0.15, hoursPerCrewDay: 8, crewDayRoundStep: 0.5, payTravelTime: true,
      travelCostPerUnit: 0.65, travelSpeed: 35, mobilizationFee: 40, machines: 2, fuelPerMachineHour: 4.5, wearPerMachineHour: 6, overheadPct: 0.1, overheadFixedPerJob: 75, overheadFixedPerCrewDay: 45,
      contingencyPct: 0.05, minMargin: 0.2, conservativeMargin: 0.3, targetMargin: 0.4, premiumMargin: 0.5, minJobCharge: 450, roundStep: 5, taxRate: 0.07 },
    library: [
      { name: 'Parking lot cleaning', unit: 'sq ft', productionRate: 1200, chemicalPerUnit: 0.003, consumablePerUnit: 0.0008 },
      { name: 'Sidewalk cleaning', unit: 'sq ft', productionRate: 700, chemicalPerUnit: 0.0035, consumablePerUnit: 0.001 },
      { name: 'Building exterior cleaning', unit: 'sq ft', productionRate: 500, crewOverride: 3, laborRateOverride: 30, chemicalPerUnit: 0.009, consumablePerUnit: 0.0015 },
      { name: 'Fence cleaning', unit: 'lin ft', productionRate: 120, chemicalPerUnit: 0.02, consumablePerUnit: 0.005 },
    ],
    factors: { condition: { Light: 1, Moderate: 1.1, Heavy: 1.25 }, access: { Easy: 1, Difficult: 1.2 }, height: { 'Ground level': 1, Ladder: 1.3 }, obstruction: { None: 1, Heavy: 1.2 } },
    zones: [
      { id: 'a', name: 'North lot', service: 'Parking lot cleaning', quantity: 42000, unit: 'sq ft', condition: 'Moderate', access: 'Easy', height: 'Ground level', obstruction: 'None', waterOk: true, setupHours: 1, teardownHours: 0.5 },
      { id: 'b', name: 'Walks', service: 'Sidewalk cleaning', quantity: 6200, unit: 'sq ft', condition: 'Heavy', access: 'Easy', height: 'Ground level', obstruction: 'None', waterOk: true, setupHours: 0.5, teardownHours: 0.25 },
    ],
    site: { distanceOneWay: 18 }, extras: [],
  };
}

export function randomInput(r: () => number): EstimateInput {
  const b = baseInput();
  const s = b.settings;
  s.laborRate = Math.round(between(r, 12, 60) * 100) / 100;
  s.crewSize = 1 + Math.floor(r() * 5);
  s.employerPct = Math.round(between(r, 0, 0.4) * 100) / 100;
  s.overheadPct = Math.round(between(r, 0, 0.3) * 100) / 100;
  s.contingencyPct = Math.round(between(r, 0, 0.15) * 100) / 100;
  s.minMargin = Math.round(between(r, 0.05, 0.3) * 100) / 100;
  s.targetMargin = Math.round(between(r, 0.3, 0.55) * 100) / 100;
  s.crewDayRoundStep = pick(r, [0, 0.25, 0.5, 1]);
  s.roundStep = pick(r, [0, 1, 5, 10, 25]);
  s.minJobCharge = Math.round(between(r, 0, 800));
  s.payTravelTime = r() < 0.5;
  b.site.distanceOneWay = Math.round(between(r, 0, 80));
  const n = 1 + Math.floor(r() * 8);
  b.zones = [];
  for (let i = 0; i < n; i++) {
    const svc = pick(r, b.library);
    b.zones.push({ id: 'z' + i, name: 'Zone ' + i, service: svc.name, quantity: Math.round(between(r, 50, 120000)), unit: svc.unit,
      condition: pick(r, ['Light', 'Moderate', 'Heavy']), access: pick(r, ['Easy', 'Difficult']), height: pick(r, ['Ground level', 'Ladder']), obstruction: pick(r, ['None', 'Heavy']),
      waterOk: true, setupHours: Math.round(between(r, 0, 3) * 4) / 4, teardownHours: Math.round(between(r, 0, 2) * 4) / 4 });
  }
  return b;
}
