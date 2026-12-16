import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCost, costProperties, EngineError } from '../src/index.ts';
import { baseInput } from './helpers.ts';

test('one property aggregates to exactly the single-site result', () => {
  const i = baseInput(); const a = costProperties([{ propertyId: 'p1', label: 'P1', input: i }]);
  assert.equal(a.combined.totalCost, computeCost(i).totalCost); assert.equal(a.combined.inputHash, computeCost(i).inputHash);
});
test('two properties: totals are additive, fixed per-job overhead charged once, lines conserve', () => {
  const i = baseInput(); i.settings.overheadFixedPerJob = 150;
  const j = { ...baseInput(), site: { distanceOneWay: 22 } }; j.settings.overheadFixedPerJob = 150;
  const a = costProperties([{ propertyId: 'p1', label: 'P1', input: i }, { propertyId: 'p2', label: 'P2', input: j }]);
  const alone1 = computeCost(i), alone2 = computeCost(j);
  assert.equal(a.combined.lines.overheadFixedJob, alone1.lines.overheadFixedJob, 'second property must not re-charge the job fee');
  assert.ok(a.combined.totalCost < alone1.totalCost + alone2.totalCost || alone2.lines.overheadFixedJob === 0);
  const sumParts = a.properties.reduce((s, p) => s + p.cost.totalCost, 0); assert.equal(a.combined.totalCost, sumParts);
  const L = a.combined.lines; assert.equal(a.combined.directCost, L.onsiteWages + L.paidTravelWages + L.employerCosts + L.chemicalsLibrary + L.consumablesLibrary + L.chemicalsExtra + L.consumablesExtra + L.fuel + L.wear + L.vehicleTravel + L.mobilization + L.rental + L.otherDirect);
  assert.equal(a.combined.totalCost, a.combined.directCost + a.combined.overhead + a.combined.contingency);
  assert.equal(a.combined.area, alone1.area + alone2.area);
});
test('rejects empty and duplicate property lists with typed errors', () => {
  assert.throws(() => costProperties([]), (e) => e instanceof EngineError && e.code === 'INVALID_INPUT');
  const i = baseInput(); assert.throws(() => costProperties([{ propertyId: 'x', label: 'a', input: i }, { propertyId: 'x', label: 'b', input: i }]), EngineError);
});
