import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apportion, buildScenarios, ceilToMultiple, computeCost, EngineError, minimumQuote, priceForMargin, toMinor, toPpm, ENGINE_VERSION, sha256Hex, hashInput, formatMoney, decimalsFor, convertQuantity, validateInput } from '../src/index.ts';
import { baseInput, mulberry32, randomInput, between } from './helpers.ts';

const N = 300; // generated cases per property

test('money: toMinor / rounding / ceilings (boundary and rounding tests)', () => {
  assert.equal(toMinor(0.005), 1); assert.equal(toMinor(0.004), 0); assert.equal(toMinor(19.995), 2000); assert.equal(toMinor(1.005), 101);
  assert.equal(ceilToMultiple(2501, 500), 3000); assert.equal(ceilToMultiple(2500, 500), 2500); assert.equal(ceilToMultiple(0, 500), 0);
  assert.equal(priceForMargin(1000, 0), 1000); assert.equal(priceForMargin(6000, toPpm(0.4)), 10000); assert.equal(priceForMargin(6001, toPpm(0.4)), 10002); // ceil: 6001/0.6 = 10001.67
  assert.equal(priceForMargin(0, toPpm(0.4)), 0);
  assert.throws(() => priceForMargin(100, toPpm(1)), EngineError);
  assert.throws(() => priceForMargin(100, -1), EngineError);
});
test('currency precision: JPY has 0 decimals, USD 2; unknown currency is a typed error', () => {
  assert.equal(decimalsFor('JPY'), 0); assert.equal(toMinor(1234.5, 0), 1235);
  assert.equal(formatMoney(123456, 'USD'), '$1,234.56'); assert.equal(formatMoney(123456, 'JPY', 'ja-JP'), '￥123,456');
  assert.equal(formatMoney(123456, 'EUR', 'de-DE').replace(/\s/g, ' '), '1.234,56 €');
  const i = baseInput(); i.settings.currency = 'XXX';
  assert.throws(() => computeCost(i), (e: any) => e instanceof EngineError && e.code === 'INVALID_INPUT');
});
test('cross-unit: sq ft <-> sq m and lin ft <-> lin m conversions round trip; incompatible units give 0', () => {
  assert.ok(Math.abs(convertQuantity(convertQuantity(1000, 'sq ft', 'sq m'), 'sq m', 'sq ft') - 1000) < 1e-9);
  assert.ok(Math.abs(convertQuantity(100, 'lin m', 'lin ft') - 328.0839895) < 1e-6);
  assert.equal(convertQuantity(100, 'sq ft', 'lin ft'), 0); assert.equal(convertQuantity(-5, 'sq ft', 'sq ft'), 0);
  const a = baseInput(); const b = baseInput();
  b.zones = [{ ...b.zones[0]!, quantity: Math.round(42000 * 0.09290304 * 1e6) / 1e6, unit: 'sq m' }, b.zones[1]!];
  assert.ok(Math.abs(computeCost(a).time.productionHours - computeCost(b).time.productionHours) < 1e-3);
});
test('missing inputs are typed errors, never silent zeros', () => {
  const i = baseInput(); (i.settings as any).laborRate = undefined;
  assert.throws(() => computeCost(i), (e: any) => e.code === 'INVALID_INPUT' && /laborRate/.test(e.message));
  const j = baseInput(); j.settings.targetMargin = 1;
  assert.ok(validateInput(j).some((v) => v.code === 'MARGIN_RANGE'));
  const k = baseInput(); k.zones.push({ ...k.zones[0]! });
  assert.ok(validateInput(k).some((v) => v.code === 'DUPLICATE_ZONE'));
  const m = baseInput(); m.zones[0]!.service = 'No such service';
  const c = computeCost(m); assert.ok(c.zones[0]!.flags.includes('service_unknown')); assert.equal(c.zones[0]!.productionHours, 0);
});
test('hash: SHA-256 known vectors and canonical JSON order independence', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hashInput({ a: 1, b: [1, 2] }), hashInput({ b: [1, 2], a: 1 }));
});
test('reproducibility: same input => identical result and hash; input change => new hash; version recorded', () => {
  const a = computeCost(baseInput()), b = computeCost(baseInput());
  assert.deepEqual(a, b); assert.equal(a.engineVersion, ENGINE_VERSION);
  const c = baseInput(); c.settings.laborRate = 23;
  assert.notEqual(computeCost(c).inputHash, a.inputHash);
});
test('property: higher required margin never lowers price (monotone margin)', () => {
  const r = mulberry32(1);
  for (let n = 0; n < N; n++) {
    const cost = Math.floor(between(r, 1, 5_000_000)); const m1 = Math.floor(between(r, 0, 900_000)); const m2 = m1 + Math.floor(between(r, 0, 99_000));
    assert.ok(priceForMargin(cost, m2) >= priceForMargin(cost, m1));
  }
});
test('property: price at margin m achieves margin >= m and one cent less does not (exact ceiling)', () => {
  const r = mulberry32(2);
  for (let n = 0; n < N; n++) {
    const cost = Math.floor(between(r, 100, 9_000_000)); const m = Math.floor(between(r, 0, 950_000));
    const p = priceForMargin(cost, m);
    assert.ok(BigInt(p - cost) * 1_000_000n >= BigInt(m) * BigInt(p), 'meets margin');
    assert.ok(BigInt(p - 1 - cost) * 1_000_000n < BigInt(m) * BigInt(p - 1), 'minimal');
  }
});
test('property: adding a zone never lowers total cost; costs are non-negative and consistent', () => {
  const r = mulberry32(3);
  for (let n = 0; n < N; n++) {
    const inp = randomInput(r); const c0 = computeCost(inp);
    assert.ok(c0.totalCost >= 0 && c0.directCost >= 0 && c0.overhead >= 0);
    assert.equal(c0.totalCost, c0.directCost + c0.overhead + c0.contingency);
    const extra = { ...inp.zones[0]!, id: 'extra', quantity: 1000 };
    const c1 = computeCost({ ...inp, zones: [...inp.zones, extra] });
    assert.ok(c1.totalCost >= c0.totalCost, `adding zone lowered cost ${c0.totalCost} -> ${c1.totalCost}`);
  }
});
test('property: cost is non-decreasing in time multiplier and in every cost multiplier (monotonicity)', () => {
  const r = mulberry32(4);
  for (let n = 0; n < 120; n++) {
    const inp = randomInput(r);
    let prev = -1;
    for (const t of [0, 0.5, 1, 1.5, 2, 3]) { const c = computeCost({ ...inp, timeMultiplier: t }).totalCost; assert.ok(c >= prev, `time ${t}`); prev = c; }
    for (const k of ['labor', 'fuel', 'chemicals', 'equipment', 'travel', 'overhead', 'contingency', 'quantity'] as const) {
      const lo = computeCost({ ...inp, multipliers: { [k]: 1 } }).totalCost, hi = computeCost({ ...inp, multipliers: { [k]: 1.3 } }).totalCost;
      assert.ok(hi >= lo, `${k} multiplier lowered cost`);
    }
  }
});
test('property: final bid >= minimum job charge and >= rounded price; floor flag consistent; round-up to step', () => {
  const r = mulberry32(5);
  for (let n = 0; n < N; n++) {
    const inp = randomInput(r); const c = computeCost(inp);
    const sc = buildScenarios(c, { settings: inp.settings, area: c.area });
    const step = toMinor(inp.settings.roundStep), min = toMinor(inp.settings.minJobCharge);
    for (const k of ['conservative', 'target', 'premium'] as const) {
      const s = sc[k];
      if (c.totalCost === 0) { assert.equal(s.finalBid, 0); continue; }
      assert.ok(s.finalBid >= min); assert.ok(s.priceRounded >= s.priceBeforeRounding);
      if (step > 0) assert.equal(s.priceRounded % step, 0);
      assert.equal(s.floorApplied, s.priceRounded < min);
      assert.equal(s.finalBid, Math.max(s.priceRounded, min));
    }
    const st = inp.settings; // ordering of bids follows ordering of margins (monotone)
    if (st.conservativeMargin <= st.targetMargin && st.targetMargin <= st.premiumMargin) assert.ok(sc.conservative.finalBid <= sc.target.finalBid && sc.target.finalBid <= sc.premium.finalBid);
    assert.ok(minimumQuote(c.totalCost, inp.settings) >= min);
  }
});
test('property: apportion conserves the total exactly and respects zero weights', () => {
  const r = mulberry32(6);
  for (let n = 0; n < N; n++) {
    const k = 1 + Math.floor(r() * 9); const w = Array.from({ length: k }, () => (r() < 0.2 ? 0 : Math.round(between(r, 1, 1000))));
    const total = Math.floor(between(r, 0, 10_000_000)); const out = apportion(total, w);
    assert.equal(out.reduce((a, b) => a + b, 0), total); assert.ok(out.every((x) => x >= 0 && Number.isInteger(x)));
    if (w.some((x) => x > 0)) w.forEach((x, i) => { if (x === 0) assert.equal(out[i], 0); });
  }
});
test('historical recalculation: a stored estimate recomputes identically after the live rate card changes', () => {
  const stored = baseInput(); const first = computeCost(stored);
  const live = baseInput(); live.library[0]!.productionRate = 900; live.settings.laborRate = 30; // the "new rate version"
  const second = computeCost(structuredClone(stored)); // old estimate re-opened with ITS OWN pinned inputs
  assert.equal(second.inputHash, first.inputHash); assert.equal(second.totalCost, first.totalCost);
  assert.notEqual(computeCost(live).totalCost, first.totalCost);
});
test('boundary: zero zones => zero cost and zero bid; one-cent differences are preserved in integer minor units', () => {
  const i = baseInput(); i.zones = []; const c = computeCost(i);
  assert.equal(c.totalCost, 0); assert.equal(buildScenarios(c, { settings: i.settings, area: 0 }).target.finalBid, 0);
  const j = baseInput(); j.settings.roundStep = 0; j.settings.minJobCharge = 0;
  const cj = computeCost(j); const s = buildScenarios(cj, { settings: j.settings, area: cj.area });
  assert.equal(s.target.finalBid, priceForMargin(cj.totalCost, toPpm(0.4)));
});
