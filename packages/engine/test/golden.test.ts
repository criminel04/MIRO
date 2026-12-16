import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildScenarios, computeCost, evaluateHealth, minimumQuote, toMinor } from '../src/index.ts';
import type { EstimateInput, ScenarioKey } from '../src/index.ts';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'golden');
const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();

function toInput(fx: any): EstimateInput {
  const s = fx.settings;
  return {
    settings: { ...s, areaUnit: s.areaUnit, distanceUnit: s.distanceUnit, taxRate: s.taxRate },
    // v1.1.1 resolves duplicate service names with MATCH (first row wins). The new engine rejects duplicates, so the importer keeps the first row.
    library: fx.library.filter((l: any, i: number, a: any[]) => a.findIndex((m) => m.name === l.name) === i).map((l: any) => ({ ...l, crewOverride: l.crewOverride ?? undefined, laborRateOverride: l.laborRateOverride ?? undefined, minCharge: l.minCharge ?? undefined })),
    factors: fx.factors,
    zones: fx.zones.map((z: any) => ({ ...z, group: z.group ?? undefined })),
    site: fx.site, extras: fx.extras,
  };
}
const near = (a: number, b: number, tol: number, msg: string) => assert.ok(Math.abs(a - b) <= tol, `${msg}: engine ${a} vs workbook ${b} (tol ${tol})`);

assert.ok(files.length >= 15, 'expected at least 15 golden fixtures');

for (const f of files) {
  const fx = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const e = fx.expected;
  test(`golden ${fx.source}: time and area`, () => {
    const c = computeCost(toInput(fx));
    near(c.area, e.area, 1e-6, 'area');
    near(c.time.productionHours, e.time.production, 1e-9, 'production hours');
    near(c.time.setupHours, e.time.setup, 1e-9, 'setup');
    near(c.time.teardownHours, e.time.teardown, 1e-9, 'teardown');
    near(c.time.additionalHours, e.time.additional, 1e-9, 'additional');
    near(c.time.onsiteHours, e.time.onsite, 1e-9, 'on-site hours');
    near(c.time.crewDaysRounded, e.time.daysRounded, 1e-9, 'crew days rounded');
    near(c.time.trips, e.time.trips, 0, 'trips');
    near(c.time.travelHours, e.time.travelHours, 1e-9, 'travel hours');
    near(c.time.totalPersonHours, e.time.totalPH, 1e-9, 'person hours');
  });
  test(`golden ${fx.source}: cost lines within half a cent each, total within 12 cents`, () => {
    const c = computeCost(toInput(fx));
    const L = c.lines, d = 100, half = 0.005 + 1e-9;
    near(L.onsiteWages / d, e.lines.onsiteWages, half, 'on-site wages');
    near(L.paidTravelWages / d, e.lines.paidTravelWages, half, 'paid travel wages');
    near(L.employerCosts / d, e.lines.employer, half, 'employer costs');
    near(L.chemicalsLibrary / d, e.lines.chemLib, half, 'chemicals library');
    near(L.consumablesLibrary / d, e.lines.consLib, half, 'consumables library');
    near(L.fuel / d, e.lines.fuel, half, 'fuel');
    near(L.wear / d, e.lines.wear, half, 'wear');
    near(L.vehicleTravel / d, e.lines.vehicle, half, 'vehicle');
    near(L.mobilization / d, e.lines.mobilization, half, 'mobilization');
    near(L.rental / d, e.lines.rental, half, 'rental');
    near(L.otherDirect / d, e.lines.other, half, 'other direct');
    near(c.directCost / d, e.lines.direct, 0.08, 'direct total');
    near(c.overhead / d, e.lines.overhead, 0.08, 'overhead total');
    near(c.contingency / d, e.lines.contingency, 0.02, 'contingency');
    near(c.totalCost / d, e.lines.total, 0.12, 'TOTAL job cost');
  });
  test(`golden ${fx.source}: scenario prices EXACT (rounded price, floor, final bid, minimum quote)`, () => {
    const inp = toInput(fx);
    const c = computeCost(inp);
    const sc = buildScenarios(c, { settings: inp.settings, area: c.area });
    for (const k of ['conservative', 'target', 'premium'] as ScenarioKey[]) {
      const ex = e.scenarios[k];
      assert.equal(sc[k].priceRounded, toMinor(ex.rounded), `${k} rounded price`);
      assert.equal(sc[k].finalBid, toMinor(ex.final), `${k} final bid`);
      assert.equal(sc[k].floorApplied, ex.floorApplied, `${k} floor applied`);
    }
    assert.equal(minimumQuote(c.totalCost, inp.settings), toMinor(e.minimumQuote), 'required minimum quote');
    assert.equal(sc.target.priceRounded, toMinor(e.targetQuote), 'required quote for TARGET margin (BID C42)');
  });
  test(`golden ${fx.source}: bid health statuses match the workbook`, () => {
    const inp = toInput(fx);
    const c = computeCost(inp);
    const sc = buildScenarios(c, { settings: inp.settings, area: c.area, manualPriceMinor: fx.selection.manual ? toMinor(fx.selection.manual) : 0 });
    const key = ({ Conservative: 'conservative', Target: 'target', Premium: 'premium', 'Manual override': 'manual' } as any)[fx.selection.scenario] as ScenarioKey;
    const h = evaluateHealth(inp, c, {
      selected: sc[key], checklistCompleteness: e.checklist ?? 0, requiredSettingsBlank: e.requiredBlank ?? 0, servicesBelowOwnMinimum: e.servicesBelow ?? 0,
      travelAssumptionsEntered: true, equipmentAssumptionsEntered: true,
    });
    const byLabel = new Map(h.checks.map((x) => [x.label, x.status]));
    const map: Record<string, string> = {
      'Inspection data entered': 'Inspection data entered', 'Measurements complete': 'Measurements complete', 'Labor time calculated': 'Labor time calculated',
      'Water & access recorded': 'Water & access recorded', 'Cost assumptions complete': 'Cost assumptions complete', 'Minimum job charge': 'Minimum job charge',
      'Margin vs target': 'Margin vs target', 'Margin vs minimum acceptable': 'Margin vs minimum acceptable', 'Service minimum charges': 'Service minimum charges',
      'Inspection checklist': 'Inspection checklist', 'Manual bid': 'Manual bid',
    };
    for (const [wbLabel, ourLabel] of Object.entries(map)) {
      const exp = e.health[wbLabel];
      if (exp === undefined) continue;
      assert.equal(byLabel.get(ourLabel), exp, `health "${wbLabel}"`);
    }
  });
}

import { recurringVisit } from '../src/index.ts';
for (const f of files) {
  const fx = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  if (!fx.recurring.profiles.length) continue;
  test(`golden ${fx.source}: recurring visit profiles (cost within 0.15, bid EXACT)`, () => {
    const inp = toInput(fx);
    const c = computeCost(inp);
    for (const p of fx.recurring.profiles) {
      const v = recurringVisit(c, inp.settings, { name: p.name, scopePct: p.scopePct, rentalPerVisit: p.rental, otherPerVisit: p.other }, fx.recurring.marginUsed, fx.recurring.minChargeUsed);
      near(v.onsiteHours, p.expectedOnsite, 1e-9, `${p.name} onsite`);
      near(v.crewDays, p.expectedDays, 1e-9, `${p.name} crew days`);
      near(v.trips, p.expectedTrips, 0, `${p.name} trips`);
      near(v.cost / 100, p.expectedCost, 0.15, `${p.name} cost per visit`);
      assert.equal(v.bid, toMinor(p.expectedBid), `${p.name} bid per visit`);
    }
  });
}

test('golden sensitivity check: changing the rounding increment changes the final bid (tests are not vacuous)', () => {
  const fx = JSON.parse(readFileSync(join(dir, 'SITEBID_PRO_DEMO.json'), 'utf8'));
  const inp = toInput(fx);
  inp.settings.roundStep = 1;
  const c = computeCost(inp);
  const sc = buildScenarios(c, { settings: inp.settings, area: c.area });
  assert.notEqual(sc.target.finalBid, toMinor(fx.expected.scenarios.target.final));
});
