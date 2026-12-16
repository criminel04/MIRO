import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateShared, analyzeBuckets, analyzeCompetitorPrice, bidNoBid, breakEvenEscalator, breakEvenPrice, breakEvenProductivity, buildScenarios, categoriesFromCost, computeCost, evaluateHealth, marginBelow, minimumQuote, projectContract, sensitivity, suggestRate, toPpm } from '../src/index.ts';
import type { EstimateInput, SiteDriver } from '../src/index.ts';
import { baseInput, mulberry32, randomInput, between } from './helpers.ts';

function setup(i: EstimateInput = baseInput()) {
  const c = computeCost(i);
  const sc = buildScenarios(c, { settings: i.settings, area: c.area });
  return { i, c, sc };
}

test('sensitivity: every driver increase lowers margin at a fixed price; decrease raises it; productivity +20% = production time x1.2', () => {
  const { i, c, sc } = setup();
  const rows = sensitivity(i, sc.target.finalBid, [-10, 10, 20]);
  for (const r of rows) { if (r.deltaPct > 0) assert.ok(r.marginChangePts <= 1e-9, `${r.driver} +${r.deltaPct}`); if (r.deltaPct < 0) assert.ok(r.marginChangePts >= -1e-9, `${r.driver} ${r.deltaPct}`); }
  const prod20 = rows.find((r) => r.driver === 'productivity' && r.deltaPct === 20)!;
  assert.equal(prod20.totalCost, computeCost({ ...i, timeMultiplier: 1.2 }).totalCost);
  assert.ok(prod20.totalCost > c.totalCost);
  assert.equal(rows.length, 9 * 3);
});
test('break-even productivity: result is the exact boundary of the full engine (bisection oracle)', () => {
  const { i, sc } = setup();
  for (const thr of [0.2, 0.4, 0.0]) {
    const price = sc.target.finalBid;
    const be = breakEvenProductivity(i, price, thr);
    assert.ok(be.maxTimeMultiplier !== null && !be.unbounded);
    const at = computeCost({ ...i, timeMultiplier: be.maxTimeMultiplier! });
    assert.ok(!marginBelow(price - at.totalCost, price, toPpm(thr), 0), 'meets threshold at boundary');
    const beyond = computeCost({ ...i, timeMultiplier: be.maxTimeMultiplier! + 1e-4 });
    assert.ok(marginBelow(price - beyond.totalCost, price, toPpm(thr), 0), 'fails just beyond the boundary');
    assert.ok(be.maxTolerablePersonHours! > 0 && be.minProductivityShare! < 1 + 1e-9 === (be.maxTimeMultiplier! >= 1));
  }
  assert.ok(breakEvenProductivity(i, sc.target.finalBid, 0.4).maxTimeMultiplier! >= 1); // target price at target margin => t* >= 1
  assert.equal(breakEvenProductivity(i, 1, 0.2).maxTimeMultiplier, null); // price below fixed costs => no tolerance
});
test('competitor analysis: hours supported at own costs; below-cost price flagged; never infers competitor data', () => {
  const { i, c, sc } = setup();
  const a = analyzeCompetitorPrice(i, sc.target.finalBid, sc.target.finalBid);
  assert.ok(a.atMargins[1]!.maxTimeMultiplier! >= 1 - 1e-6 && a.atMargins[1]!.maxTimeMultiplier! < 1.05); // target price @ target margin ~ modelled hours
  assert.ok(a.atMargins[0]!.supportedOnsiteHours! > a.atMargins[1]!.supportedOnsiteHours!); // lower margin supports more hours
  assert.ok(/YOUR cost model/.test(a.disclaimer));
  const low = analyzeCompetitorPrice(i, Math.floor(c.totalCost * 0.5), sc.target.finalBid);
  assert.ok(low.marginAtCompetitorPrice < 0 && low.vsMinimumQuote < 0);
  const tiny = analyzeCompetitorPrice(i, 100, sc.target.finalBid);
  assert.equal(tiny.atMargins[0]!.maxTimeMultiplier, null); assert.match(tiny.atMargins[0]!.note, /fixed costs/);
});
test('bid/no-bid advice is advisory and deterministic', () => {
  const { i, c, sc } = setup();
  const health = (sel: any) => evaluateHealth(i, c, { selected: sel, checklistCompleteness: 1, requiredSettingsBlank: 0, servicesBelowOwnMinimum: 0, travelAssumptionsEntered: true, equipmentAssumptionsEntered: true });
  assert.equal(bidNoBid(i, c, sc.target, health(sc.target)).primary, 'submit');
  const low = buildScenarios(c, { settings: i.settings, area: c.area, manualPriceMinor: minimumQuote(c.totalCost, i.settings) - 100000 }).manual;
  const adv = bidNoBid(i, c, low, health(low));
  assert.equal(adv.primary, 'increase_price'); assert.equal(adv.advisoryOnly, true);
  const rej = bidNoBid(i, c, sc.target, health(sc.target), { competitorPriceMinor: Math.floor(c.totalCost * 0.8) });
  assert.ok(rej.recommendations.some((r) => r.action === 'reject') && rej.recommendations.some((r) => r.action === 'reduce_scope'));
  const empty = { ...i, zones: [] }; const ce = computeCost(empty); const sce = buildScenarios(ce, { settings: i.settings, area: 0 });
  assert.equal(bidNoBid(empty, ce, sce.target, evaluateHealth(empty, ce, { selected: sce.target, checklistCompleteness: 0, requiredSettingsBlank: 0, servicesBelowOwnMinimum: 0, travelAssumptionsEntered: true, equipmentAssumptionsEntered: true })).primary, 'complete_data');
  assert.ok(breakEvenPrice(c.totalCost) === c.totalCost);
});
test('health: verdict is the worst severity; capacity/plausibility checks use ONLY user-supplied limits', () => {
  const { i, c, sc } = setup();
  const h = evaluateHealth(i, c, { selected: sc.target, checklistCompleteness: 0.5, requiredSettingsBlank: 0, servicesBelowOwnMinimum: 0, travelAssumptionsEntered: true, equipmentAssumptionsEntered: true, availableCrewDays: 1, maxPlausibleQuantity: 10000 });
  assert.equal(h.verdict, 'WARNING');
  assert.ok(h.checks.find((x) => x.id === 'capacity')!.status === 'WARNING' && h.checks.find((x) => x.id === 'plausible')!.status === 'WARNING');
  const h2 = evaluateHealth(i, c, { selected: sc.target, checklistCompleteness: 1, requiredSettingsBlank: 0, servicesBelowOwnMinimum: 0, travelAssumptionsEntered: true, equipmentAssumptionsEntered: true });
  assert.equal(h2.verdict, 'OK'); assert.ok(!h2.checks.some((x) => x.id === 'capacity' || x.id === 'plausible')); // no invented limits
  const none = computeCost({ ...i, zones: [] });
  assert.equal(evaluateHealth(i, none, { selected: buildScenarios(none, { settings: i.settings, area: 0 }).target, checklistCompleteness: 1, requiredSettingsBlank: 0, servicesBelowOwnMinimum: 0, travelAssumptionsEntered: true, equipmentAssumptionsEntered: true }).verdict, 'CRITICAL');
});

function sites(): SiteDriver[] {
  return [
    { id: 'p1', name: 'Plaza', crewHours: 100, area: 50000, directCost: 800000, ownCost: 1000000, price: 1700000 },
    { id: 'p2', name: 'Warehouse', crewHours: 60, area: 90000, directCost: 500000, ownCost: 600000, price: 1000000 },
    { id: 'p3', name: 'Offices', crewHours: 40, area: 10000, directCost: 300000, ownCost: 350000, price: 650000 },
  ];
}
test('portfolio: all four rules conserve shared cost EXACTLY and leave the aggregate unchanged; method changes site margins', () => {
  const pools = [{ label: 'Mobilization', amount: 150001 }, { label: 'Travel', amount: 99999 }, { label: 'Overhead', amount: 333333 }];
  const results = (['crew_hours', 'area', 'direct_cost', 'equal'] as const).map((r) => allocateShared(sites(), pools, r));
  for (const r of results) {
    assert.equal(r.shares.reduce((a, s) => a + s.allocatedTotal, 0), 583333);
    for (const p of pools) assert.equal(r.shares.reduce((a, s) => a + s.allocated[p.label]!, 0), p.amount);
    assert.equal(r.aggregate.profit, r.shares.reduce((a, s) => a + s.profit, 0));
  }
  assert.ok(results.every((r) => r.aggregate.profit === results[0]!.aggregate.profit));
  assert.notDeepEqual(results[0]!.shares.map((s) => s.margin), results[1]!.shares.map((s) => s.margin));
  const eq = results[3]!.shares.map((s) => s.allocatedTotal); assert.ok(Math.max(...eq) - Math.min(...eq) <= 3);
  const zero = allocateShared([{ ...sites()[0]!, area: 0 }, sites()[1]!], [{ label: 'x', amount: 1000 }], 'area');
  assert.equal(zero.shares[0]!.allocatedTotal, 0); assert.equal(zero.shares[1]!.allocatedTotal, 1000);
});
test('portfolio property: random sites and pools always conserve', () => {
  const r = mulberry32(11);
  for (let n = 0; n < 200; n++) {
    const k = 1 + Math.floor(r() * 7);
    const s: SiteDriver[] = Array.from({ length: k }, (_, j) => ({ id: 's' + j, name: 'S' + j, crewHours: Math.round(between(r, 0, 500)), area: Math.round(between(r, 0, 200000)), directCost: Math.round(between(r, 0, 5e6)), ownCost: Math.round(between(r, 1e5, 5e6)), price: Math.round(between(r, 1e5, 9e6)), customWeight: Math.round(between(r, 0, 10)) }));
    const pools = [{ label: 'a', amount: Math.round(between(r, 0, 1e7)) }, { label: 'b', amount: Math.round(between(r, 0, 1e7)) }];
    for (const rule of ['crew_hours', 'area', 'direct_cost', 'equal', 'custom'] as const) {
      const out = allocateShared(s, pools, rule);
      assert.equal(out.shares.reduce((a, x) => a + x.allocatedTotal, 0), pools[0]!.amount + pools[1]!.amount);
    }
  }
});

test('multi-year: flat case, escalation vs closed form, erosion and floor detection, break-even escalator is the exact boundary', () => {
  const { c, sc } = setup();
  const baseCost = categoriesFromCost(c);
  assert.equal(Object.values(baseCost).reduce((a, b) => a + b, 0), c.totalCost);
  const flat = projectContract({ baseCost, basePrice: sc.target.finalBid, years: 5, priceEscalatorPpm: 0, costGrowthPpm: {}, floorMarginPpm: toPpm(0.2) });
  assert.ok(flat.rows.every((r) => r.price === sc.target.finalBid && r.cost === c.totalCost)); assert.equal(flat.erosionDetected, false);
  const esc = projectContract({ baseCost, basePrice: 1_000_000, years: 6, priceEscalatorPpm: 30_000, costGrowthPpm: {}, floorMarginPpm: 0 });
  esc.rows.forEach((r, k) => assert.ok(Math.abs(r.price - 1_000_000 * 1.03 ** k) <= k + 1, `year ${r.year} compounding`));
  const erode = projectContract({ baseCost, basePrice: sc.target.finalBid, years: 5, priceEscalatorPpm: 0, costGrowthPpm: { labor: 50_000, fuel: 60_000, materials: 40_000, equipment: 30_000, travel: 40_000, overhead: 30_000, contingency: 30_000, other: 30_000 }, floorMarginPpm: toPpm(0.35) });
  assert.ok(erode.erosionDetected && erode.marginErosionPts > 1); assert.ok(erode.yearsBelowFloor.length > 0);
  for (let k = 1; k < erode.rows.length; k++) assert.ok(erode.rows[k]!.marginPpm <= erode.rows[k - 1]!.marginPpm);
  const params = { baseCost, basePrice: sc.target.finalBid, years: 5, costGrowthPpm: { labor: 50_000, fuel: 60_000, materials: 40_000, equipment: 30_000, travel: 40_000, overhead: 30_000, contingency: 30_000, other: 30_000 }, floorMarginPpm: toPpm(0.35) };
  const be = breakEvenEscalator(params);
  assert.ok(be.escalatorPpm! > 0);
  assert.equal(projectContract({ ...params, priceEscalatorPpm: be.escalatorPpm! }).yearsBelowFloor.length, 0);
  assert.ok(projectContract({ ...params, priceEscalatorPpm: be.escalatorPpm! - 1 }).yearsBelowFloor.length > 0);
  const lowBase = breakEvenEscalator({ ...params, basePrice: Math.floor(c.totalCost * 1.05) });
  assert.equal(lowBase.escalatorPpm, null); assert.match(lowBase.reason, /Year 1/);
  assert.throws(() => projectContract({ ...params, years: 0, priceEscalatorPpm: 0 }));
});

test('learning: data gate, median, dispersion, exclusions, versioned suggestion with margin impact', () => {
  const obs = (job: string, est: number, act: number, ex = false) => ({ jobId: job, bucket: 'Parking lot cleaning|asphalt', estimatedHours: est, actualHours: act, excluded: ex });
  const few = analyzeBuckets([obs('j1', 10, 12), obs('j2', 10, 13), obs('j3', 10, 11)])[0]!;
  assert.equal(few.status, 'insufficient_data'); assert.equal(few.median, null); assert.equal(few.confidence, 'none'); assert.match(few.limitations[0]!, /Needs at least 5/);
  const same = analyzeBuckets([obs('j1', 10, 12), obs('j1', 10, 12), obs('j1', 10, 12), obs('j1', 10, 12), obs('j1', 10, 12)])[0]!;
  assert.equal(same.status, 'insufficient_data'); // 5 samples but 1 distinct job
  const ok = analyzeBuckets([obs('j1', 10, 12), obs('j2', 10, 13), obs('j3', 10, 11), obs('j4', 10, 12), obs('j5', 10, 14), obs('j6', 10, 40, true)])[0]!;
  assert.equal(ok.status, 'ready'); assert.equal(ok.validSamples, 5); assert.equal(ok.excludedSamples, 1); assert.ok(Math.abs(ok.median! - 1.2) < 1e-9); assert.ok(ok.max! < 1.5); assert.equal(ok.sourceJobs.length, 5);
  const i = baseInput(); const s = suggestRate(i, 'Parking lot cleaning', ok)!;
  assert.ok(Math.abs(s.suggestedRate - 1000) < 1e-9); assert.ok(s.marginImpact.costDelta > 0);
  assert.equal(i.library[0]!.productionRate, 1200); // never mutates the live rate
  assert.equal(suggestRate(i, 'Parking lot cleaning', few), null);
  assert.equal(suggestRate(i, 'Unknown', ok), null);
});
