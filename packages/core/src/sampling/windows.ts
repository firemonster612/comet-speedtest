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

// A burst on the edge of a bin can skew a rate computed over the bin grid.
// Keep only the two cumulative readings that bound the measured arrivals.
export class ArrivalRate {
  private firstAt: number | undefined;
  private firstBytes = 0;
  private lastAt = 0;
  private lastBytes = 0;

  record(at: number, totalBytes: number): void {
    this.firstAt ??= at;
    if (at === this.firstAt) this.firstBytes = totalBytes;
    this.lastAt = at;
    this.lastBytes = totalBytes;
  }

  get bitsPerSecond(): number | null {
    if (this.firstAt === undefined || this.lastAt <= this.firstAt) return null;
    return bitsPerSecond(this.lastBytes - this.firstBytes, this.lastAt - this.firstAt);
  }
}
