import type { EstimateInput } from './types.ts';
import { computeCost } from './cost.ts';

export interface Observation {
  jobId: string; bucket: string;          // e.g. "Parking lot cleaning|asphalt|moderate"
  estimatedHours: number; actualHours: number;
  excluded?: boolean; excludedReason?: string; // weather, scope change, rework, etc. (user-flagged)
}
export interface LearningPolicy { minSamples: number; minDistinctJobs: number; }
export const DEFAULT_POLICY: LearningPolicy = { minSamples: 5, minDistinctJobs: 3 }; // ASSUMPTION; owner-configurable; not an industry benchmark

export interface BucketStats {
  bucket: string; validSamples: number; distinctJobs: number; excludedSamples: number;
  status: 'insufficient_data' | 'ready';
  median: number | null; min: number | null; max: number | null; q1: number | null; q3: number | null; mad: number | null;
  sourceJobs: string[];
  confidence: 'none' | 'low' | 'moderate';
  limitations: string[];
}

function median(a: number[]): number { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; }
function quantile(a: number[], q: number): number { const s = [...a].sort((x, y) => x - y); const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1)); return s[idx]!; }

export function analyzeBuckets(obs: Observation[], policy: LearningPolicy = DEFAULT_POLICY): BucketStats[] {
  const by = new Map<string, Observation[]>();
  for (const o of obs) { if (!by.has(o.bucket)) by.set(o.bucket, []); by.get(o.bucket)!.push(o); }
  const out: BucketStats[] = [];
  for (const [bucket, list] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const valid = list.filter((o) => !o.excluded && o.estimatedHours > 0 && o.actualHours > 0 && Number.isFinite(o.actualHours));
    const ratios = valid.map((o) => o.actualHours / o.estimatedHours);
    const jobs = [...new Set(valid.map((o) => o.jobId))];
    const ready = valid.length >= policy.minSamples && jobs.length >= policy.minDistinctJobs;
    const med = ratios.length ? median(ratios) : null;
    const limitations: string[] = [];
    if (!ready) limitations.push(`Needs at least ${policy.minSamples} valid samples from ${policy.minDistinctJobs} distinct jobs (has ${valid.length} from ${jobs.length}). Thresholds are planning assumptions.`);
    limitations.push('Ratios describe your past jobs only; they are not a market benchmark and do not predict unusual conditions.');
    const mad = med !== null ? median(ratios.map((r) => Math.abs(r - med))) : null;
    const cv = med && mad !== null ? mad / med : null;
    out.push({
      bucket, validSamples: valid.length, distinctJobs: jobs.length, excludedSamples: list.length - valid.length,
      status: ready ? 'ready' : 'insufficient_data', median: ready ? med : null,
      min: ratios.length ? Math.min(...ratios) : null, max: ratios.length ? Math.max(...ratios) : null,
      q1: ratios.length ? quantile(ratios, 0.25) : null, q3: ratios.length ? quantile(ratios, 0.75) : null, mad,
      sourceJobs: jobs, confidence: !ready ? 'none' : valid.length >= policy.minSamples * 2 && (cv ?? 1) <= 0.15 ? 'moderate' : 'low', limitations,
    });
  }
  return out;
}

export interface RateSuggestion { service: string; currentRate: number; suggestedRate: number; medianRatio: number; marginImpact: { costBefore: number; costAfter: number; costDelta: number }; stats: BucketStats; }

/** New production rate = old rate / median(actual/estimated hours). Returns null when the data gate is not met. */
export function suggestRate(input: EstimateInput, service: string, stats: BucketStats): RateSuggestion | null {
  if (stats.status !== 'ready' || stats.median === null || !(stats.median > 0)) return null;
  const svc = input.library.find((l) => l.name === service);
  if (!svc || !(svc.productionRate > 0)) return null;
  const suggested = Math.round((svc.productionRate / stats.median) * 100) / 100;
  const before = computeCost(input);
  const after = computeCost({ ...input, library: input.library.map((l) => (l.name === service ? { ...l, productionRate: suggested } : l)) });
  return { service, currentRate: svc.productionRate, suggestedRate: suggested, medianRatio: stats.median, marginImpact: { costBefore: before.totalCost, costAfter: after.totalCost, costDelta: after.totalCost - before.totalCost }, stats };
}
