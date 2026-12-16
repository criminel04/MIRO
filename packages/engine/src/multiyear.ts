import type { CostResult } from './types.ts';
import { PPM, marginBelow, roundHalfUp } from './money.ts';

export type CostCategory = 'labor' | 'materials' | 'fuel' | 'equipment' | 'travel' | 'other' | 'overhead' | 'contingency';
export type CategoryAmounts = Record<CostCategory, number>;

export function categoriesFromCost(c: CostResult): CategoryAmounts {
  const l = c.lines;
  return {
    labor: l.onsiteWages + l.paidTravelWages + l.employerCosts,
    materials: l.chemicalsLibrary + l.consumablesLibrary + l.chemicalsExtra + l.consumablesExtra,
    fuel: l.fuel, equipment: l.wear + l.rental, travel: l.vehicleTravel + l.mobilization, other: l.otherDirect,
    overhead: c.overhead, contingency: c.contingency,
  };
}

export interface MultiYearInput {
  baseCost: CategoryAmounts;           // year-1 cost by category (minor units)
  basePrice: number;                   // year-1 price (minor units)
  years: number;                       // 1..30
  priceEscalatorPpm: number | number[]; // annual increase applied from year 2 (single value or per-year array for years 2..n)
  costGrowthPpm: Partial<Record<CostCategory, number>>; // annual growth per category; default 0
  floorMarginPpm: number;              // walk-away margin
}
export interface YearRow { year: number; price: number; cost: number; profit: number; marginPpm: number; belowFloor: boolean; cost_by_category: CategoryAmounts; }
export interface MultiYearResult {
  rows: YearRow[];
  totalPrice: number; totalCost: number; totalProfit: number; contractMarginPpm: number;
  yearsBelowFloor: number[];
  marginErosionPts: number;            // first-year margin minus last-year margin (percentage points)
  erosionDetected: boolean;
  roundingRule: string;
}
const CATS: CostCategory[] = ['labor', 'materials', 'fuel', 'equipment', 'travel', 'other', 'overhead', 'contingency'];

function grow(v: number, ppm: number): number { return roundHalfUp((v * (PPM + ppm)) / PPM); }

export function projectContract(inp: MultiYearInput): MultiYearResult {
  if (!(inp.years >= 1 && inp.years <= 30 && Number.isInteger(inp.years))) throw new Error('years must be an integer 1..30');
  const rows: YearRow[] = [];
  let cat: CategoryAmounts = { ...inp.baseCost };
  let price = inp.basePrice;
  for (let y = 1; y <= inp.years; y++) {
    if (y > 1) {
      const esc = Array.isArray(inp.priceEscalatorPpm) ? (inp.priceEscalatorPpm[y - 2] ?? inp.priceEscalatorPpm[inp.priceEscalatorPpm.length - 1] ?? 0) : inp.priceEscalatorPpm;
      price = grow(price, esc);
      const next = { ...cat };
      for (const k of CATS) next[k] = grow(cat[k], inp.costGrowthPpm[k] ?? 0);
      cat = next;
    }
    const cost = CATS.reduce((a, k) => a + cat[k], 0);
    const profit = price - cost;
    const marginPpm = price > 0 ? Math.trunc((profit * PPM) / price) : 0;
    rows.push({ year: y, price, cost, profit, marginPpm, belowFloor: marginBelow(profit, price, inp.floorMarginPpm, 0), cost_by_category: { ...cat } });
  }
  const tp = rows.reduce((a, r) => a + r.price, 0), tc = rows.reduce((a, r) => a + r.cost, 0);
  const erosion = ((rows[0]!.marginPpm - rows[rows.length - 1]!.marginPpm) / PPM) * 100;
  return {
    rows, totalPrice: tp, totalCost: tc, totalProfit: tp - tc, contractMarginPpm: tp > 0 ? Math.trunc(((tp - tc) * PPM) / tp) : 0,
    yearsBelowFloor: rows.filter((r) => r.belowFloor).map((r) => r.year), marginErosionPts: erosion, erosionDetected: erosion > 0.5 && rows.length > 1,
    roundingRule: 'Each category and the price are compounded year by year and rounded half-up to a minor unit at every step.',
  };
}

export interface BreakEvenEscalator { escalatorPpm: number | null; searched: [number, number]; iterations: number; reason: string; }

/** Smallest constant annual price escalator (resolution = 1 ppm) that keeps every year at or above the floor margin. */
export function breakEvenEscalator(inp: Omit<MultiYearInput, 'priceEscalatorPpm'>, maxPpm = 1_000_000): BreakEvenEscalator {
  const ok = (e: number) => projectContract({ ...inp, priceEscalatorPpm: e }).yearsBelowFloor.length === 0;
  const r: BreakEvenEscalator = { escalatorPpm: null, searched: [0, maxPpm], iterations: 0, reason: '' };
  const first = projectContract({ ...inp, priceEscalatorPpm: 0 }).rows[0]!;
  if (first.belowFloor) { r.reason = 'Year 1 is already below the floor margin: no escalator can fix year 1. Re-price the base year.'; return r; }
  if (ok(0)) { r.escalatorPpm = 0; r.reason = 'Flat pricing already holds the floor margin in every year.'; return r; }
  if (!ok(maxPpm)) { r.reason = 'Even the maximum searched escalator does not hold the floor margin (cost growth too high).'; return r; }
  let lo = 0, hi = maxPpm;
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (ok(mid)) hi = mid; else lo = mid; r.iterations++; }
  r.escalatorPpm = hi; r.reason = 'Smallest constant annual escalator, found by bisection over the full projection.';
  return r;
}
