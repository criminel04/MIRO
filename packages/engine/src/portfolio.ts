import { apportion } from './money.ts';

export type AllocationRule = 'crew_hours' | 'area' | 'direct_cost' | 'equal' | 'custom';
export interface SiteDriver { id: string; name: string; crewHours: number; area: number; directCost: number; customWeight?: number; ownCost: number; price: number; }
export interface SharedCostPool { label: string; amount: number; }
export interface AllocationResult {
  rule: AllocationRule;
  shares: { id: string; name: string; allocated: Record<string, number>; allocatedTotal: number; totalCost: number; price: number; profit: number; margin: number }[];
  aggregate: { totalOwnCost: number; totalShared: number; totalCost: number; totalPrice: number; profit: number; margin: number };
}

function weights(sites: SiteDriver[], rule: AllocationRule): number[] {
  switch (rule) {
    case 'crew_hours': return sites.map((s) => s.crewHours);
    case 'area': return sites.map((s) => s.area);
    case 'direct_cost': return sites.map((s) => s.directCost);
    case 'equal': return sites.map(() => 1);
    case 'custom': return sites.map((s) => s.customWeight ?? 0);
  }
}

/** Shared costs are apportioned with largest-remainder, so site shares ALWAYS sum exactly to the pool (conservation). */
export function allocateShared(sites: SiteDriver[], pools: SharedCostPool[], rule: AllocationRule): AllocationResult {
  const w = weights(sites, rule);
  const perPool = pools.map((p) => ({ p, parts: apportion(p.amount, w) }));
  const shares = sites.map((s, i) => {
    const allocated: Record<string, number> = {};
    let tot = 0;
    for (const { p, parts } of perPool) { allocated[p.label] = parts[i]!; tot += parts[i]!; }
    const cost = s.ownCost + tot;
    const profit = s.price - cost;
    return { id: s.id, name: s.name, allocated, allocatedTotal: tot, totalCost: cost, price: s.price, profit, margin: s.price > 0 ? profit / s.price : 0 };
  });
  const totalOwn = sites.reduce((a, s) => a + s.ownCost, 0), totalShared = pools.reduce((a, p) => a + p.amount, 0), totalPrice = sites.reduce((a, s) => a + s.price, 0);
  const totalCost = totalOwn + totalShared;
  return { rule, shares, aggregate: { totalOwnCost: totalOwn, totalShared, totalCost, totalPrice, profit: totalPrice - totalCost, margin: totalPrice > 0 ? (totalPrice - totalCost) / totalPrice : 0 } };
}
