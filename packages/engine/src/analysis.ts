import type { CostResult, EstimateInput, HealthReport, ScenarioResult } from './types.ts';
import { computeCost } from './cost.ts';
import { breakEvenPrice, minimumQuote } from './pricing.ts';
import { decimalsFor, marginBelow, marginFraction, toPpm, toMinor } from './money.ts';

export type Driver = 'labor' | 'productivity' | 'fuel' | 'chemicals' | 'equipment' | 'travel' | 'overhead' | 'contingency' | 'quantity';

export interface SensitivityRow {
  driver: Driver; deltaPct: number; totalCost: number; profit: number; margin: number; marginChangePts: number; belowWalkAway: boolean;
}

function costWith(input: EstimateInput, driver: Driver, factor: number): CostResult {
  if (driver === 'productivity') return computeCost({ ...input, timeMultiplier: (input.timeMultiplier ?? 1) * factor });
  return computeCost({ ...input, multipliers: { ...(input.multipliers ?? {}), [driver]: ((input.multipliers ?? {})[driver] ?? 1) * factor } });
}

/**
 * Sensitivity at a FIXED price: how margin moves when one driver changes. For 'productivity'
 * a delta of +20 means crews are 20% slower (production time x1.20).
 */
export function sensitivity(input: EstimateInput, priceMinor: number, deltasPct: number[] = [-10, 10, 20], drivers: Driver[] = ['labor','productivity','fuel','chemicals','equipment','travel','overhead','contingency','quantity']): SensitivityRow[] {
  const base = computeCost(input);
  const baseMargin = marginFraction(priceMinor - base.totalCost, priceMinor);
  const rows: SensitivityRow[] = [];
  for (const d of drivers) for (const p of deltasPct) {
    const c = costWith(input, d, 1 + p / 100);
    const profit = priceMinor - c.totalCost;
    rows.push({ driver: d, deltaPct: p, totalCost: c.totalCost, profit, margin: marginFraction(profit, priceMinor), marginChangePts: (marginFraction(profit, priceMinor) - baseMargin) * 100, belowWalkAway: marginBelow(profit, priceMinor, toPpm(input.settings.minMargin)) });
  }
  return rows;
}

export interface BreakEvenResult {
  priceMinor: number;
  thresholdMargin: number;
  /** Largest production-time multiplier that still meets the threshold margin (1.25 = crews may be 25% slower). null = already failing at 1.0 and no t>=0 works. */
  maxTimeMultiplier: number | null;
  unbounded: boolean;
  /** Productivity (units/hour) as a share of the modelled rate that is still acceptable = 1 / maxTimeMultiplier. */
  minProductivityShare: number | null;
  maxTolerableOnsiteHours: number | null;
  maxTolerablePersonHours: number | null;
  iterations: number;
  searchInterval: [number, number];
}

/** Bisection over the FULL engine (cost is a step function because crew days round up, so no closed form). */
export function breakEvenProductivity(input: EstimateInput, priceMinor: number, thresholdMargin: number, tMax = 50): BreakEvenResult {
  const thr = toPpm(thresholdMargin);
  const ok = (t: number) => { const c = computeCost({ ...input, timeMultiplier: (input.timeMultiplier ?? 1) * t }); return !marginBelow(priceMinor - c.totalCost, priceMinor, thr, 0); };
  const res: BreakEvenResult = { priceMinor, thresholdMargin, maxTimeMultiplier: null, unbounded: false, minProductivityShare: null, maxTolerableOnsiteHours: null, maxTolerablePersonHours: null, iterations: 0, searchInterval: [0, tMax] };
  if (priceMinor <= 0) return res;
  if (ok(tMax)) { res.unbounded = true; res.maxTimeMultiplier = tMax; return res; }
  if (!ok(0)) return res; // fixed costs alone break the threshold
  let lo = 0, hi = tMax;
  for (let i = 0; i < 80 && hi - lo > 1e-7; i++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; res.iterations++; }
  res.maxTimeMultiplier = lo;
  res.minProductivityShare = lo > 0 ? 1 / lo : null;
  const c = computeCost({ ...input, timeMultiplier: (input.timeMultiplier ?? 1) * lo });
  res.maxTolerableOnsiteHours = c.time.onsiteHours;
  res.maxTolerablePersonHours = c.time.totalPersonHours;
  return res;
}

export interface CompetitorAnalysis {
  competitorPriceMinor: number;
  atMargins: { label: string; margin: number; supportableCost: number; maxTimeMultiplier: number | null; supportedOnsiteHours: number | null; supportedPersonHours: number | null; impliedProductivityShare: number | null; note: string }[];
  yourCost: number;
  marginAtCompetitorPrice: number;
  profitAtCompetitorPrice: number;
  vsMinimumQuote: number;         // competitor price - your minimum quote (negative = below walk-away)
  vsTargetQuote: number;
  disclaimer: string;
}

/** What labor hours does the competitor's price support at YOUR costs? Never infers the competitor's costs or scope. */
export function analyzeCompetitorPrice(input: EstimateInput, competitorPriceMinor: number, targetQuote: number): CompetitorAnalysis {
  const base = computeCost(input);
  const s = input.settings;
  const rows: CompetitorAnalysis['atMargins'] = [];
  for (const [label, margin] of [['Your walk-away margin', s.minMargin], ['Your target margin', s.targetMargin], ['Break-even (0% margin)', 0]] as [string, number][]) {
    const supportable = Math.floor((competitorPriceMinor * (1_000_000 - toPpm(margin))) / 1_000_000);
    const ok = (t: number) => computeCost({ ...input, timeMultiplier: (input.timeMultiplier ?? 1) * t }).totalCost <= supportable;
    let t: number | null = null, note = '';
    if (competitorPriceMinor <= 0) note = 'No competitor price entered.';
    else if (!ok(0)) note = 'Your fixed costs (setup, travel, mobilization, overhead) alone exceed this price at this margin.';
    else {
      const tMax = 50;
      if (ok(tMax)) { t = tMax; note = 'Supports more than 50x the modelled production time.'; }
      else { let lo = 0, hi = tMax; for (let i = 0; i < 80 && hi - lo > 1e-7; i++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; } t = lo; }
    }
    let onsite: number | null = null, person: number | null = null;
    if (t !== null) { const c = computeCost({ ...input, timeMultiplier: (input.timeMultiplier ?? 1) * t }); onsite = c.time.onsiteHours; person = c.time.totalPersonHours; }
    rows.push({ label, margin, supportableCost: supportable, maxTimeMultiplier: t, supportedOnsiteHours: onsite, supportedPersonHours: person, impliedProductivityShare: t && t > 0 ? 1 / t : null, note });
  }
  const profit = competitorPriceMinor - base.totalCost;
  return {
    competitorPriceMinor, atMargins: rows, yourCost: base.totalCost, marginAtCompetitorPrice: marginFraction(profit, competitorPriceMinor), profitAtCompetitorPrice: profit,
    vsMinimumQuote: competitorPriceMinor - minimumQuote(base.totalCost, s), vsTargetQuote: competitorPriceMinor - targetQuote,
    disclaimer: 'Computed only from YOUR cost model. It says nothing about the competitor\'s actual scope, costs or productivity; compare scope item by item before drawing conclusions.',
  };
}

export type BidAction = 'complete_data' | 'submit' | 'increase_price' | 'reduce_scope' | 'negotiate_terms' | 'reject';
export interface Recommendation { action: BidAction; reason: string; evidence: string[]; }
export interface BidAdvice { advisoryOnly: true; recommendations: Recommendation[]; primary: BidAction; }

/** Deterministic rules. The system advises; a person decides. */
export function bidNoBid(input: EstimateInput, cost: CostResult, selected: ScenarioResult, health: HealthReport, opts: { competitorPriceMinor?: number; availableCrewDays?: number } = {}): BidAdvice {
  const s = input.settings;
  const recs: Recommendation[] = [];
  const minQ = minimumQuote(cost.totalCost, s);
  const dataCritical = health.checks.filter((c) => c.status === 'CRITICAL' && ['inspection', 'measurements', 'labor', 'costs'].includes(c.id));
  if (dataCritical.length) recs.push({ action: 'complete_data', reason: 'Required inputs are missing, so no price can be trusted yet.', evidence: dataCritical.map((c) => c.message) });
  else {
    if (selected.finalBid > 0 && marginBelow(selected.grossProfit, selected.finalBid, toPpm(s.minMargin))) recs.push({ action: 'increase_price', reason: `Selected price is below your walk-away margin; the minimum quote is ${(minQ / 10 ** decimalsFor(s.currency)).toFixed(2)} ${s.currency}.`, evidence: [`margin ${(selected.grossMargin * 100).toFixed(1)}% < ${(s.minMargin * 100).toFixed(1)}%`] });
    else if (selected.finalBid > 0 && marginBelow(selected.grossProfit, selected.finalBid, toPpm(s.targetMargin))) recs.push({ action: 'negotiate_terms', reason: 'Margin is above walk-away but below target: consider terms, scope or timing before discounting further.', evidence: [`margin ${(selected.grossMargin * 100).toFixed(1)}% < target ${(s.targetMargin * 100).toFixed(1)}%`] });
    if (opts.competitorPriceMinor && opts.competitorPriceMinor > 0 && opts.competitorPriceMinor < minQ) recs.push({ action: 'reduce_scope', reason: 'The competing price is below your minimum quote at the current scope. Matching it requires reducing scope or accepting a margin below your walk-away.', evidence: [`competitor ${opts.competitorPriceMinor} < minimum quote ${minQ} (minor units)`] });
    if (opts.competitorPriceMinor && opts.competitorPriceMinor > 0 && opts.competitorPriceMinor < breakEvenPrice(cost.totalCost)) recs.push({ action: 'reject', reason: 'The competing price is below your estimated cost: matching it would lose money on the modelled scope.', evidence: [`competitor ${opts.competitorPriceMinor} < cost ${cost.totalCost} (minor units)`] });
    if (opts.availableCrewDays !== undefined && cost.time.crewDaysRounded > opts.availableCrewDays) recs.push({ action: 'negotiate_terms', reason: 'Required crew-days exceed your stated capacity for the window: negotiate dates or phasing.', evidence: [`needs ${cost.time.crewDaysRounded} > ${opts.availableCrewDays} crew-days`] });
    if (!recs.length) recs.push({ action: 'submit', reason: 'Margin meets your target and no blocking issue was found by the checks.', evidence: [`margin ${(selected.grossMargin * 100).toFixed(1)}%`, `health ${health.verdict}`] });
  }
  return { advisoryOnly: true, recommendations: recs, primary: recs[0]!.action };
}
export { toMinor };
