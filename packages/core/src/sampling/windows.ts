import type { SpeedSample, SpeedWindow, ThroughputPhase } from "../results/resultTypes";
import { bitsPerSecond } from "./sampleCollector";

export function buildWindows(
  phase: ThroughputPhase,
  samples: readonly SpeedSample[],
): SpeedWindow[] {
  return samples.map((sample, index) => ({
    phase,
    index,
    sampleCount: 1,
    startedAtMs: sample.startedAtMs,
    endedAtMs: sample.endedAtMs,
    averageBitsPerSecond: sample.bitsPerSecond,
    sampleIndexes: [index],
    warmup: sample.warmup,
  }));
}

export function finalBitsPerSecond(samples: readonly SpeedSample[]): number {
  let bytes = 0;
  let durationMs = 0;
  for (const sample of samples) {
    if (sample.warmup) continue;
    bytes += sample.bytes;
    durationMs += sample.durationMs;
  }
  return durationMs > 0 ? bitsPerSecond(bytes, durationMs) : 0;
}
