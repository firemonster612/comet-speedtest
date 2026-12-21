import type { LatencyResult, ThroughputPhase } from "../results/resultTypes";
import { percentileFromSorted, sortNumbersInPlace } from "../sampling/percentile";
import { rateVariability } from "../sampling/steadyState";
import type { ThroughputPhaseResult } from "./phaseResult";

export function variability(
  phase: ThroughputPhaseResult | null,
  direction: ThroughputPhase,
  idle: LatencyResult | null,
) {
  if (!phase) return null;
  const rates = (phase.throughput.windows ?? [])
    .filter((w) => !w.warmup)
    .map((w) => w.averageBitsPerSecond);
  const variation = rateVariability(rates);
  sortNumbersInPlace(rates);
  // No measured bins leave no range: null, which analytics cannot read as 0.
  const low = rates.length > 0 ? percentileFromSorted(rates, 10) : null;
  const high = rates.length > 0 ? percentileFromSorted(rates, 90) : null;
  const median = percentileFromSorted(rates, 50);
  const spread =
    low !== null && high !== null && median > 0 ? (high - low) / median : 0;
  // On long paths, upload request cycles can vary even on a steady line.
  const varied =
    rates.length >= 3 &&
    (direction === "download"
      ? spread >= 0.15
      : spread >= 0.2 && idle?.medianMs != null && idle.medianMs < 100);
  return { ...variation, low, high, varied };
}
