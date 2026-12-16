import type { CostResult, EstimateInput, ScenarioKey, ScenarioResult, Settings } from './types.ts';
import { PPM, ceilToMultiple, decimalsFor, marginBelow, marginFraction, priceForMargin, toMinor, toPpm, roundHalfUp } from './money.ts';

export interface PricingContext {
  settings: Settings;
  area: number;
  manualPriceMinor?: number;       // user typed price (minor units)
  competitorPriceMinor?: number;   // competitor's entered price (minor units), excl. tax
  customMarginPpm?: number;
}

function stepMinor(s: Settings): number { return toMinor(s.roundStep, decimalsFor(s.currency)); }
export function minChargeMinor(s: Settings): number { return toMinor(s.minJobCharge, decimalsFor(s.currency)); }

/** v1.1.1: price = cost/(1-margin) rounded UP to the increment; final bid = max(rounded, minimum job charge). */
export function priceAtMargin(costMinor: number, marginPpm: number, s: Settings): { before: number; rounded: number; final: number; floorApplied: boolean } {
  const before = priceForMargin(costMinor, marginPpm);
  const step = stepMinor(s);
  const rounded = before <= 0 ? 0 : step > 0 ? ceilToMultiple(before, step) : before;
  const min = minChargeMinor(s);
  const final = rounded <= 0 ? 0 : Math.max(rounded, min);
  return { before, rounded, final, floorApplied: rounded > 0 && rounded < min };
}

/** Required MINIMUM quote (BID C41): higher of the minimum job charge and cost/(1 - walk-away margin), rounded up. */
export function minimumQuote(costMinor: number, s: Settings): number {
  const min = minChargeMinor(s);
  if (costMinor <= 0) return min;
  const p = priceAtMargin(costMinor, toPpm(s.minMargin), s);
  return Math.max(min, p.rounded);
}

/** Break-even price: the lowest price that does not lose money (margin 0), rounded up to a minor unit. */
export function breakEvenPrice(costMinor: number): number { return Math.max(0, costMinor); }

function build(key: ScenarioKey, label: string, cost: CostResult, ctx: PricingContext, marginPpm: number | null, directPrice?: number): ScenarioResult {
  const s = ctx.settings;
  const dec = decimalsFor(s.currency);
  let before = 0, rounded = 0, final = 0, floor = false, below = false;
  if (directPrice !== undefined) {
    before = rounded = final = Math.max(0, Math.round(directPrice));
    below = final > 0 && final < minChargeMinor(s);
  } else if (marginPpm !== null && cost.totalCost > 0) {
    const r = priceAtMargin(cost.totalCost, marginPpm, s);
    before = r.before; rounded = r.rounded; final = r.final; floor = r.floorApplied;
  }
  const profit = final > 0 ? final - cost.totalCost : 0;
  const tax = toMinor((final / 10 ** dec) * s.taxRate, dec);
  return {
    key, label, marginUsedPpm: marginPpm, priceBeforeRounding: before, priceRounded: rounded, floorApplied: floor, belowMinimum: below,
    finalBid: final, grossProfit: profit, grossMargin: marginFraction(profit, final),
    markupOnCost: final > 0 && cost.totalCost > 0 ? final / cost.totalCost - 1 : 0,
    pricePerArea: final > 0 && ctx.area > 0 ? final / 10 ** dec / ctx.area : 0, tax, totalInclTax: final + tax,
  };
}

export function buildScenarios(cost: CostResult, ctx: PricingContext): Record<ScenarioKey, ScenarioResult> {
  const s = ctx.settings;
  return {
    conservative: build('conservative', 'Conservative', cost, ctx, toPpm(s.conservativeMargin)),
    target: build('target', 'Target', cost, ctx, toPpm(s.targetMargin)),
    premium: build('premium', 'Premium', cost, ctx, toPpm(s.premiumMargin)),
    manual: build('manual', 'Manual', cost, ctx, null, ctx.manualPriceMinor ?? 0),
    competitor: build('competitor', "Match competitor's entered price", cost, ctx, null, ctx.competitorPriceMinor ?? 0),
    custom: build('custom', 'Custom margin', cost, ctx, ctx.customMarginPpm ?? null),
  };
}

export function isMarginBelow(profit: number, price: number, targetFraction: number): boolean {
  return marginBelow(profit, price, toPpm(targetFraction));
}
export { PPM, roundHalfUp };
