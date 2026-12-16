/**
 * Money primitives. All monetary AMOUNTS are integers in minor units (cents).
 * Unit RATES (e.g. $0.004 chemical per sq ft) are decimal numbers in major units
 * because they are legitimately sub-cent; an amount is rounded half-up to a minor
 * unit exactly once, at the cost-line where the rate is applied.
 */
export const CURRENCY_DECIMALS: Record<string, number> = { USD: 2, GBP: 2, EUR: 2, CAD: 2, AUD: 2, CHF: 2, JPY: 0 };

export class EngineError extends Error {
  readonly code: string;
  readonly path: string;
  constructor(code: string, path: string, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.path = path;
  }
}

export function decimalsFor(currency: string): number {
  const d = CURRENCY_DECIMALS[currency];
  if (d === undefined) throw new EngineError('UNKNOWN_CURRENCY', 'currency', `Unsupported currency "${currency}" (add it to CURRENCY_DECIMALS)`);
  return d;
}

/** Round half away from zero for non-negative values; throws on non-finite. */
export function roundHalfUp(x: number): number {
  if (!Number.isFinite(x)) throw new EngineError('NON_FINITE', '', `Non-finite number ${x}`);
  const r = Math.floor(Math.abs(x) + 0.5 + 1e-9);
  return x < 0 ? -r : r;
}

/** Convert a major-unit decimal (e.g. 22.5) to integer minor units. */
export function toMinor(major: number, decimals = 2): number {
  return roundHalfUp(major * 10 ** decimals);
}
export function fromMinor(minor: number, decimals = 2): number {
  return minor / 10 ** decimals;
}
export function formatMoney(minor: number, currency: string, locale = 'en-US'): string {
  const d = decimalsFor(currency);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(minor / 10 ** d);
}

/** Margins are carried as parts-per-million integers (0.4 -> 400000). */
export const PPM = 1_000_000;
export function toPpm(fraction: number): number {
  return Math.round(fraction * PPM);
}

/** ceil(a/b) for positive integers using BigInt (no overflow). */
export function ceilDiv(a: number, b: number): number {
  if (b <= 0) throw new EngineError('DIV_ZERO', '', 'ceilDiv by non-positive');
  const A = BigInt(a), B = BigInt(b);
  return Number((A + B - 1n) / B);
}
export function ceilToMultiple(a: number, step: number): number {
  if (step <= 0) return a;
  return ceilDiv(a, step) * step;
}

/**
 * Price that achieves gross margin m on cost c:  price = c / (1 - m)  rounded UP
 * to the minor unit (exact integer arithmetic, no float noise).
 */
export function priceForMargin(costMinor: number, marginPpm: number): number {
  if (marginPpm >= PPM) throw new EngineError('MARGIN_RANGE', 'margin', 'Margin must be below 100%');
  if (marginPpm < 0) throw new EngineError('MARGIN_RANGE', 'margin', 'Margin must not be negative');
  if (costMinor <= 0) return 0;
  const num = BigInt(costMinor) * BigInt(PPM);
  const den = BigInt(PPM - marginPpm);
  return Number((num + den - 1n) / den);
}

/** True when profit/price is below (target - tolerancePpm). Exact integer comparison. */
export function marginBelow(profitMinor: number, priceMinor: number, targetPpm: number, tolerancePpm = 10): boolean {
  if (priceMinor <= 0) return false;
  return BigInt(profitMinor) * BigInt(PPM) < BigInt(targetPpm - tolerancePpm) * BigInt(priceMinor);
}
/** profit/price as a fraction (display only; never used for decisions). */
export function marginFraction(profitMinor: number, priceMinor: number): number {
  return priceMinor > 0 ? profitMinor / priceMinor : 0;
}

/** Excel-style ROUND(x, 6) then CEILING(.., step) for float hour/day quantities. */
export function ceilToStepFloat(x: number, step: number): number {
  if (!(step > 0)) return x;
  const q = Math.round((Math.round(x * 1e6) / 1e6 / step) * 1e9) / 1e9;
  return Math.ceil(q) * step;
}

/**
 * Largest-remainder apportionment: split `total` (integer) across non-negative weights
 * so shares are integers and sum exactly to total. Ties resolved by lowest index.
 */
export function apportion(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) {
    const base = Math.floor(total / n);
    const out = new Array(n).fill(base) as number[];
    let rem = total - base * n;
    for (let i = 0; rem > 0; i = (i + 1) % n, rem--) out[i] += 1;
    return out;
  }
  const exact = weights.map((w) => (total * w) / sum);
  const floors = exact.map((e) => Math.floor(e + 1e-9));
  let rem = total - floors.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, frac: e - Math.floor(e + 1e-9) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rem > 0 && k < order.length; k++, rem--) floors[order[k]!.i]! += 1;
  return floors;
}
