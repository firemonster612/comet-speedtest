import type { LatencyResult, ThroughputPhase } from "../results/resultTypes";
import { percentileFromSorted, sortNumbersInPlace } from "../sampling/percentile";
import { rateVariability } from "../sampling/steadyState";
import { blocks, variationShows } from "../sampling/variation";
import type { ThroughputPhaseResult } from "./phaseResult";

/** Each direction's variability. A line that changed in one may have in the other. */
export function variability(
  download: ThroughputPhaseResult | null,
  upload: ThroughputPhaseResult | null,
  idle: LatencyResult | null,
) {
  const changing = download?.changing === true || upload?.changing === true;
  return {
    download: phaseVariability(download, "download", idle, changing),
    upload: phaseVariability(upload, "upload", idle, changing),
  };
}

function phaseVariability(
  phase: ThroughputPhaseResult | null,
  direction: ThroughputPhase,
  idle: LatencyResult | null,
  changing: boolean,
) {
  if (!phase || phase.unmeasured) return null;
  const rates = blocks(
    (phase.throughput.windows ?? [])
      .filter((w) =>
        phase.lineFromMs === undefined ? !w.warmup : w.startedAtMs >= phase.lineFromMs,
      )
      .map(({ startedAtMs, endedAtMs, averageBitsPerSecond }) => {
        const durationMs = endedAtMs - startedAtMs;
        const bytes = (averageBitsPerSecond * durationMs) / 8000;
        return { startedAtMs, endedAtMs, durationMs, bytes };
      }),
  ).map((block) => (block.bytes * 8000) / block.durationMs);
  const variation = rateVariability(rates);
  sortNumbersInPlace(rates);
  // No measured bins leave no range: null, which analytics cannot read as 0.
  // A changing line may spend little time at one of its levels.
  const tail = phase.lineFromMs === undefined ? 10 : 0;
  const low = rates.length > 0 ? percentileFromSorted(rates, tail) : null;
  const high = rates.length > 0 ? percentileFromSorted(rates, 100 - tail) : null;
  const median = percentileFromSorted(rates, 50);
  const spread =
    low !== null && high !== null && median > 0 ? (high - low) / median : 0;
  // A fall the phase couldn't run past is a level change its bins may not show.
  const varied =
    changing ||
    (((rates.length >= 3 && spread >= 0.15) || phase.declined === true) &&
      variationShows(direction, idle?.medianMs ?? Infinity) &&
      // A browser's count of any upload moves in lumps.
      !(direction === "upload" && phase.counting === "client"));
  return { ...variation, low, high, varied };
}
