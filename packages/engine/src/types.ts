export type AreaUnit = 'sq ft' | 'sq m';
export type Currency = string;

export interface Settings {
  currency: Currency;
  areaUnit: AreaUnit;
  distanceUnit: 'miles' | 'km';
  crewSize: number;
  laborRate: number;            // major units per person-hour
  employerPct: number;          // fraction of wages, e.g. 0.15
  hoursPerCrewDay: number;
  crewDayRoundStep: number;     // 0 = no rounding
  payTravelTime: boolean;
  travelCostPerUnit: number;    // per distance unit driven
  travelSpeed: number;          // distance units per hour
  mobilizationFee: number;      // per trip
  machines: number;
  fuelPerMachineHour: number;
  wearPerMachineHour: number;
  overheadPct: number;          // fraction of direct
  overheadFixedPerJob: number;
  overheadFixedPerCrewDay: number;
  contingencyPct: number;       // fraction of direct
  minMargin: number;            // walk-away margin, fraction
  conservativeMargin: number;
  targetMargin: number;
  premiumMargin: number;
  minJobCharge: number;         // major units
  roundStep: number;            // price round-up increment, major units (0 = none)
  taxRate: number;              // fraction; display only, user supplied
}

export interface LibraryService {
  name: string;
  unit: string;                 // library unit: 'sq ft' | 'sq m' | 'lin ft' | 'lin m' | other
  productionRate: number;       // units per crew-hour
  crewOverride?: number;
  laborRateOverride?: number;
  chemicalPerUnit: number;
  consumablePerUnit: number;
  minCharge?: number;
}

export interface Factors {
  condition: Record<string, number>;
  access: Record<string, number>;
  height: Record<string, number>;
  obstruction: Record<string, number>;
}

export interface Zone {
  id: string;
  name: string;
  group?: string;
  service: string;
  quantity: number | null;
  unit: string;
  condition?: string;
  access?: string;
  height?: string;
  obstruction?: string;
  waterOk?: boolean;
  setupHours?: number;
  teardownHours?: number;
  additionalHours?: number;
  option?: string;
}

export interface ExtraLine {
  label: string;
  quantity: number;
  unitRate: number;
  category: 'chemical' | 'consumable' | 'rental' | 'other';
}

export interface Site {
  distanceOneWay: number;
  tripsOverride?: number;
  crewOverride?: number;
}

export interface EstimateInput {
  settings: Settings;
  library: LibraryService[];
  factors: Factors;
  zones: Zone[];
  site: Site;
  extras: ExtraLine[];
  /** Global time multiplier used by sensitivity / break-even analysis (1 = as estimated). */
  timeMultiplier?: number;
  /** Cost multipliers used by sensitivity analysis. 1 = unchanged. */
  multipliers?: Partial<Record<'labor' | 'fuel' | 'chemicals' | 'equipment' | 'travel' | 'overhead' | 'contingency' | 'quantity', number>>;
}

export interface ZoneResult {
  id: string;
  name: string;
  service: string;
  included: boolean;
  quantityLibraryUnit: number;
  areaSettingsUnit: number;
  productionRate: number;
  combinedFactor: number;
  productionHours: number;
  onsiteHours: number;
  crewSize: number;
  personHours: number;
  laborRate: number;
  wages: number;                // minor units (display; totals use unrounded sum)
  chemicals: number;
  consumables: number;
  directCost: number;
  flags: ZoneFlag[];
}
export type ZoneFlag = 'no_service' | 'no_quantity' | 'no_unit' | 'unit_mismatch' | 'no_rate' | 'water_unconfirmed' | 'service_unknown';

export interface CostLines {
  onsiteWages: number;
  paidTravelWages: number;
  employerCosts: number;
  chemicalsLibrary: number;
  consumablesLibrary: number;
  chemicalsExtra: number;
  consumablesExtra: number;
  fuel: number;
  wear: number;
  vehicleTravel: number;
  mobilization: number;
  rental: number;
  otherDirect: number;
  overheadFixedJob: number;
  overheadFixedDay: number;
  overheadPct: number;
  contingency: number;
}

export interface TimeSummary {
  crewSize: number;
  productionHours: number;
  setupHours: number;
  teardownHours: number;
  additionalHours: number;
  onsiteHours: number;
  crewDaysDecimal: number;
  crewDaysRounded: number;
  trips: number;
  roundTripDistance: number;
  travelHoursPerTrip: number;
  travelHours: number;
  onsitePersonHours: number;
  paidTravelPersonHours: number;
  totalPersonHours: number;
}

export interface TraceStep {
  id: string;
  label: string;
  formula: string;
  inputs: Record<string, number | string>;
  result: number | string;
  unit?: string;
}

export interface CostResult {
  engineVersion: string;
  inputHash: string;
  currency: string;
  zones: ZoneResult[];
  time: TimeSummary;
  lines: CostLines;
  directCost: number;
  overhead: number;
  contingency: number;
  totalCost: number;
  area: number;                 // settings area unit
  validation: ValidationIssue[];
  trace: TraceStep[];
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  path: string;
  message: string;
}

export type ScenarioKey = 'conservative' | 'target' | 'premium' | 'manual' | 'competitor' | 'custom';

export interface ScenarioResult {
  key: ScenarioKey;
  label: string;
  marginUsedPpm: number | null;
  priceBeforeRounding: number;  // minor units, exact ceil to cent
  priceRounded: number;         // minor units
  floorApplied: boolean;
  belowMinimum: boolean;
  finalBid: number;
  grossProfit: number;
  grossMargin: number;          // fraction, display
  markupOnCost: number;         // fraction, display
  pricePerArea: number;         // major units per area unit, display
  tax: number;
  totalInclTax: number;
}

export type Severity = 'OK' | 'WARNING' | 'CRITICAL' | 'INFO';
export interface HealthCheck { id: string; label: string; status: Severity; message: string; }
export interface HealthReport {
  verdict: 'OK' | 'WARNING' | 'CRITICAL';
  completenessPct: number;
  checks: HealthCheck[];
  summary: string;
}
