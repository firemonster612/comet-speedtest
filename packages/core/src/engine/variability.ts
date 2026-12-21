import type { LatencyResult, ThroughputPhase } from "../results/resultTypes";
import { percentileFromSorted, sortNumbersInPlace } from "../sampling/percentile";
import { rateVariability } from "../sampling/steadyState";
import { blocks, variationShows } from "../sampling/variation";
import type { ThroughputPhaseResult } from "./phaseResult";

export function variability(
  phase: ThroughputPhaseResult | null,
  direction: ThroughputPhase,
  idle: LatencyResult | null,
) {
  if (!phase || phase.unmeasured) return null;
  const rates = blocks(
    (phase.throughput.windows ?? [])
      .filter((w) => !w.warmup)
      .map(({ startedAtMs, endedAtMs, averageBitsPerSecond }) => {
        const durationMs = endedAtMs - startedAtMs;
        const bytes = (averageBitsPerSecond * durationMs) / 8000;
        return { startedAtMs, endedAtMs, durationMs, bytes };
      }),
  ).map((block) => (block.bytes * 8000) / block.durationMs);
  const variation = rateVariability(rates);
  sortNumbersInPlace(rates);
  // No measured bins leave no range: null, which analytics cannot read as 0.
  const low = rates.length > 0 ? percentileFromSorted(rates, 10) : null;
  const high = rates.length > 0 ? percentileFromSorted(rates, 90) : null;
  const median = percentileFromSorted(rates, 50);
  const spread =
    low !== null && high !== null && median > 0 ? (high - low) / median : 0;
  // A fall the phase couldn't run past is a level change its bins may not show.
  const varied =
    ((rates.length >= 3 && spread >= 0.15) || phase.declined === true) &&
    variationShows(direction, idle?.medianMs ?? Infinity);
  return { ...variation, low, high, varied };
}
