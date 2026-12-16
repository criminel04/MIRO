import type { CostLines, CostResult, EstimateInput, TimeSummary } from './types.ts';
import { hashInput } from './hash.ts';
import { ENGINE_VERSION, computeCost } from './cost.ts';
import { EngineError } from './money.ts';

/**
 * Multi-property aggregation.
 * Each property is costed by the single-site engine with its own distance, trips and crew override.
 * RULE (documented, tested): the fixed per-job overhead is a property of the whole JOB, so it is charged once —
 * properties after the first are costed with overheadFixedPerJob = 0. Everything else is additive.
 * The minimum job charge is applied by the pricing layer to the aggregate, not per property.
 */
export interface PropertyCost { propertyId: string; label: string; input: EstimateInput; cost: CostResult; }
export interface AggregateCost { combined: CostResult; combinedInput: EstimateInput; properties: PropertyCost[]; }

const sumRec = <T extends object>(list: T[]): T => {
  const out: Record<string, number> = {};
  for (const o of list) for (const [k, v] of Object.entries(o)) out[k] = (out[k] ?? 0) + (v as number);
  return out as T;
};

export function costProperties(props: { propertyId: string; label: string; input: EstimateInput }[]): AggregateCost {
  if (!props.length) throw new EngineError('INVALID_INPUT', 'properties', 'An estimate needs at least one property');
  const ids = new Set<string>(); for (const p of props) { if (ids.has(p.propertyId)) throw new EngineError('INVALID_INPUT', 'properties', 'Duplicate property in estimate'); ids.add(p.propertyId); }
  const costed: PropertyCost[] = props.map((p, i) => {
    const input: EstimateInput = i === 0 ? p.input : { ...p.input, settings: { ...p.input.settings, overheadFixedPerJob: 0 } };
    return { propertyId: p.propertyId, label: p.label, input, cost: computeCost(input) };
  });
  if (costed.length === 1) return { combined: costed[0]!.cost, combinedInput: costed[0]!.input, properties: costed };
  const cs = costed.map((c) => c.cost);
  const lines = sumRec<CostLines>(cs.map((c) => c.lines));
  const time = sumRec<Omit<TimeSummary, 'crewSize' | 'roundTripDistance' | 'travelHoursPerTrip'>>(cs.map((c) => { const { crewSize: _a, roundTripDistance: _b, travelHoursPerTrip: _c, ...rest } = c.time; return rest; }));
  const first = cs[0]!.time;
  const combinedTime: TimeSummary = { ...time, crewSize: first.crewSize, roundTripDistance: Math.max(...cs.map((c) => c.time.roundTripDistance)), travelHoursPerTrip: Math.max(...cs.map((c) => c.time.travelHoursPerTrip)) };
  const base = costed[0]!.input;
  const combinedInput: EstimateInput = { ...base, zones: costed.flatMap((c) => c.input.zones), extras: costed.flatMap((c) => c.input.extras) };
  const combined: CostResult = {
    engineVersion: ENGINE_VERSION, inputHash: hashInput({ properties: costed.map((c) => c.cost.inputHash), engineVersion: ENGINE_VERSION }), currency: base.settings.currency,
    zones: cs.flatMap((c) => c.zones), time: combinedTime, lines,
    directCost: cs.reduce((a, c) => a + c.directCost, 0), overhead: cs.reduce((a, c) => a + c.overhead, 0), contingency: cs.reduce((a, c) => a + c.contingency, 0),
    totalCost: cs.reduce((a, c) => a + c.totalCost, 0), area: cs.reduce((a, c) => a + c.area, 0),
    validation: costed.flatMap((c) => c.cost.validation.map((v) => ({ ...v, path: `${c.label}: ${v.path}` }))),
    trace: costed.flatMap((c) => c.cost.trace.map((t) => ({ ...t, id: `${c.propertyId}:${t.id}`, label: `${c.label} - ${t.label}` }))).concat([
      { id: 'aggregate.total', label: 'Estimate total (all properties)', formula: 'sum of property totals; fixed per-job overhead charged once', inputs: Object.fromEntries(costed.map((c) => [c.label, c.cost.totalCost])), result: cs.reduce((a, c) => a + c.totalCost, 0), unit: 'minor units' },
    ]),
  };
  return { combined, combinedInput, properties: costed };
}
