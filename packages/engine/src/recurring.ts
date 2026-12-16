import type { CostResult, Settings } from './types.ts';
import { ceilToStepFloat, decimalsFor, toMinor, toPpm } from './money.ts';
import { priceAtMargin } from './pricing.ts';

export interface VisitProfile { name: string; scopePct: number; rentalPerVisit?: number; otherPerVisit?: number; }
export interface VisitCost {
  profile: string; onsiteHours: number; crewDays: number; trips: number;
  direct: number; overhead: number; contingency: number; cost: number;
  priceBeforeRounding: number; bid: number; profit: number; margin: number;
}

/**
 * Cost and bid of ONE recurring visit that performs `scopePct` of the full job's on-site work
 * (v1.1.1 RECURRING rules). Rental/other direct costs for the visit are entered per profile.
 */
export function recurringVisit(full: CostResult, s: Settings, profile: VisitProfile, marginFraction: number, minChargeMajor: number): VisitCost {
  const dec = decimalsFor(s.currency);
  const M = (x: number) => toMinor(x, dec);
  const p = profile.scopePct;
  const onsite = full.time.onsiteHours * p;
  const days = onsite <= 0 ? 0 : s.hoursPerCrewDay > 0 ? (s.crewDayRoundStep > 0 ? ceilToStepFloat(onsite / s.hoursPerCrewDay, s.crewDayRoundStep) : onsite / s.hoursPerCrewDay) : 0;
  const trips = onsite <= 0 ? 0 : Math.max(1, Math.ceil(Math.round(days * 1e9) / 1e9));
  const L = full.lines;
  const wages = L.onsiteWages * p;
  const travelWages = s.payTravelTime ? trips * full.time.travelHoursPerTrip * full.time.crewSize * s.laborRate * 100 : 0; // minor units
  const employer = (wages + travelWages) * s.employerPct;
  const materials = (L.chemicalsLibrary + L.consumablesLibrary + L.chemicalsExtra + L.consumablesExtra) * p;
  const machineHours = full.time.productionHours * p * s.machines;
  const fuel = M(machineHours * s.fuelPerMachineHour), wear = M(machineHours * s.wearPerMachineHour);
  const vehicle = M(trips * full.time.roundTripDistance * s.travelCostPerUnit), mob = M(trips * s.mobilizationFee);
  const direct = Math.round(wages) + Math.round(travelWages) + Math.round(employer) + Math.round(materials) + fuel + wear + vehicle + mob + M(profile.rentalPerVisit ?? 0) + M(profile.otherPerVisit ?? 0);
  const overhead = onsite > 0 ? M(s.overheadFixedPerJob) + M(s.overheadFixedPerCrewDay * days) + M((direct / 10 ** dec) * s.overheadPct) : 0;
  const contingency = M((direct / 10 ** dec) * s.contingencyPct);
  const cost = direct + overhead + contingency;
  let bid = 0, before = 0;
  if (cost > 0) {
    const r = priceAtMargin(cost, toPpm(marginFraction), s);
    before = r.before;
    bid = Math.max(M(minChargeMajor), r.rounded);
  }
  const profit = bid > 0 ? bid - cost : 0;
  return { profile: profile.name, onsiteHours: onsite, crewDays: days, trips, direct, overhead, contingency, cost, priceBeforeRounding: before, bid, profit, margin: bid > 0 ? profit / bid : 0 };
}
