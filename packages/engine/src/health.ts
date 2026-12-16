import type { CostResult, EstimateInput, HealthCheck, HealthReport, ScenarioResult, Severity } from './types.ts';
import { isMarginBelow, minChargeMinor } from './pricing.ts';

export interface HealthContext {
  selected: ScenarioResult;
  checklistCompleteness: number;   // 0..1 (Done + N/A share)
  requiredSettingsBlank: number;
  servicesBelowOwnMinimum: number;
  /** Optional user-set plausibility bounds per zone, in zone units (no invented benchmarks). */
  maxPlausibleQuantity?: number;
  availableCrewDays?: number;      // user-entered capacity for the window; undefined = unknown
  travelAssumptionsEntered: boolean;
  equipmentAssumptionsEntered: boolean;
}

const rank: Record<Severity, number> = { OK: 0, INFO: 0, WARNING: 1, CRITICAL: 2 };

export function evaluateHealth(input: EstimateInput, cost: CostResult, ctx: HealthContext): HealthReport {
  const s = input.settings;
  const zones = cost.zones.filter((z) => z.included);
  const nZones = zones.length;
  const bad = (flag: string) => zones.filter((z) => (z.flags as string[]).includes(flag)).length;
  const measIssues = zones.filter((z) => z.flags.some((f) => f === 'no_service' || f === 'no_quantity' || f === 'no_unit' || f === 'unit_mismatch' || f === 'service_unknown')).length;
  const noRate = bad('no_rate');
  const waterGaps = bad('water_unconfirmed');
  const sel = ctx.selected;
  const c: HealthCheck[] = [];
  const add = (id: string, label: string, status: Severity, message: string) => c.push({ id, label, status, message });

  add('inspection', 'Inspection data entered', nZones === 0 ? 'CRITICAL' : 'OK', nZones === 0 ? 'No zones have been entered.' : `${nZones} zone(s) entered.`);
  add('measurements', 'Measurements complete', nZones === 0 ? 'CRITICAL' : measIssues > 0 ? 'WARNING' : 'OK',
    nZones === 0 ? 'Nothing has been measured.' : measIssues > 0 ? `${measIssues} zone(s) have a missing or unmatched service, quantity or unit.` : 'Every entered zone has a service, quantity and unit.');
  add('labor', 'Labor time calculated', nZones === 0 || noRate > 0 || cost.time.onsiteHours <= 0 ? 'CRITICAL' : 'OK',
    nZones === 0 ? 'No labor time without zones.' : noRate > 0 ? `${noRate} zone(s) have no production rate in the service catalog.` : cost.time.onsiteHours <= 0 ? 'No labor time was calculated.' : `Estimated ${cost.time.onsiteHours.toFixed(1)} crew-hours on site.`);
  add('water', 'Water & access recorded', nZones === 0 || waterGaps > 0 ? 'WARNING' : 'OK',
    nZones === 0 ? 'No zones to check.' : waterGaps > 0 ? `${waterGaps} zone(s) have water or access information missing or unconfirmed.` : 'Water and access recorded for every zone.');
  add('costs', 'Cost assumptions complete', !(s.laborRate > 0) || !(s.crewSize > 0) ? 'CRITICAL' : ctx.requiredSettingsBlank > 0 ? 'WARNING' : 'OK',
    !(s.laborRate > 0) || !(s.crewSize > 0) ? 'Labor rate or crew size is missing: labor cost would be understated.' : ctx.requiredSettingsBlank > 0 ? `${ctx.requiredSettingsBlank} required setting(s) are blank (enter 0 if you have no such cost).` : 'All required settings entered.');
  const min = minChargeMinor(s);
  add('minCharge', 'Minimum job charge',
    sel.finalBid <= 0 ? 'INFO' : sel.finalBid < min ? 'CRITICAL' : sel.floorApplied ? 'INFO' : 'OK',
    sel.finalBid <= 0 ? 'No bid selected yet.' : sel.finalBid < min ? 'The selected bid is BELOW your minimum job charge.' : sel.floorApplied ? 'The calculated price was below your minimum job charge, so the minimum was applied.' : 'Selected bid meets your minimum job charge.');
  const belowTarget = sel.finalBid > 0 && isMarginBelow(sel.grossProfit, sel.finalBid, s.targetMargin);
  add('marginTarget', 'Margin vs target', sel.finalBid <= 0 ? 'INFO' : belowTarget ? 'WARNING' : 'OK',
    sel.finalBid <= 0 ? 'No bid selected yet.' : belowTarget ? `Expected margin ${(sel.grossMargin * 100).toFixed(1)}% is below your target ${(s.targetMargin * 100).toFixed(1)}%.` : `Expected margin ${(sel.grossMargin * 100).toFixed(1)}% meets your target.`);
  const belowMin = sel.finalBid > 0 && isMarginBelow(sel.grossProfit, sel.finalBid, s.minMargin);
  add('marginMin', 'Margin vs minimum acceptable', sel.finalBid <= 0 ? 'INFO' : belowMin ? 'CRITICAL' : 'OK',
    sel.finalBid <= 0 ? 'No bid selected yet.' : belowMin ? `Expected margin ${(sel.grossMargin * 100).toFixed(1)}% is below your walk-away margin ${(s.minMargin * 100).toFixed(1)}%.` : 'Margin is at or above your walk-away margin.');
  add('serviceMin', 'Service minimum charges', ctx.servicesBelowOwnMinimum > 0 ? 'WARNING' : 'OK',
    ctx.servicesBelowOwnMinimum > 0 ? `${ctx.servicesBelowOwnMinimum} service(s) priced below their own minimum charge.` : 'No service is below its own minimum charge.');
  add('checklist', 'Inspection checklist', ctx.checklistCompleteness >= 1 ? 'OK' : 'WARNING', `Checklist is ${Math.round(ctx.checklistCompleteness * 100)}% complete (Done + N/A).`);
  add('manual', 'Manual bid', sel.key === 'manual' ? (sel.finalBid > 0 ? 'OK' : 'CRITICAL') : 'OK', sel.key === 'manual' ? (sel.finalBid > 0 ? 'Manual bid entered.' : 'Manual override selected but no price entered.') : 'Not used.');
  // Additions beyond v1.1.1 (requested in the v3 directive). Thresholds are user-set, never invented.
  if (ctx.maxPlausibleQuantity !== undefined) {
    const big = zones.filter((z) => z.quantityLibraryUnit > ctx.maxPlausibleQuantity!).length;
    add('plausible', 'Quantities plausible', big > 0 ? 'WARNING' : 'OK', big > 0 ? `${big} zone(s) exceed your own plausibility limit of ${ctx.maxPlausibleQuantity}.` : 'All quantities are within your plausibility limit.');
  }
  add('travel', 'Travel assumptions', ctx.travelAssumptionsEntered ? 'OK' : 'WARNING', ctx.travelAssumptionsEntered ? 'Distance and travel rates entered.' : 'Distance or travel rates are missing.');
  add('equipment', 'Equipment assumptions', ctx.equipmentAssumptionsEntered ? 'OK' : 'WARNING', ctx.equipmentAssumptionsEntered ? 'Machines and equipment rates entered.' : 'Machine count or equipment rates are missing.');
  if (ctx.availableCrewDays !== undefined) {
    const over = cost.time.crewDaysRounded > ctx.availableCrewDays;
    add('capacity', 'Crew capacity', over ? 'WARNING' : 'OK', over ? `Needs ${cost.time.crewDaysRounded} crew-days but ${ctx.availableCrewDays} are available.` : `Needs ${cost.time.crewDaysRounded} of ${ctx.availableCrewDays} available crew-days.`);
  }
  const worst = c.reduce((w, x) => Math.max(w, rank[x.status]), 0);
  const verdict = worst === 2 ? 'CRITICAL' : worst === 1 ? 'WARNING' : 'OK';
  const ok = c.filter((x) => x.status === 'OK' || x.status === 'INFO').length;
  const crit = c.filter((x) => x.status === 'CRITICAL').length, warn = c.filter((x) => x.status === 'WARNING').length;
  return {
    verdict, completenessPct: Math.round((ok / c.length) * 100), checks: c,
    summary: verdict === 'CRITICAL' ? `DO NOT SEND: ${crit} critical issue(s).` : verdict === 'WARNING' ? `REVIEW: ${warn} warning(s).` : 'READY TO PRESENT',
  };
}
