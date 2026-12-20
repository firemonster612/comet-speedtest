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

interface Reading {
  at: number;
  bytes: number;
}

// A burst on the edge of a bin can skew a rate computed over the bin grid, so
// the rate runs between two cumulative readings. TCP also holds back data that
// arrives after a lost packet until the resend fills the gap: the reader falls
// behind the wire for a round trip or more, then catches up in a burst. Each
// end of the window therefore moves, within `spanMs`, to the reading furthest
// ahead of the window's rate, where the least data was held back.
export class ArrivalRate {
  private readonly readings: Reading[] = [];
  private first = -1;

  constructor(private readonly spanMs = 0) {}

  /** `measured` is false for lead-in readings up to `spanMs` before the window. */
  record(at: number, totalBytes: number, measured = true): void {
    const last = this.readings.at(-1);
    if (last?.at === at) last.bytes = totalBytes;
    else this.readings.push({ at, bytes: totalBytes });
    if (measured && this.first < 0) this.first = this.readings.length - 1;
  }

  /** Drops lead-in readings taken before another worker joined. */
  dropLeadIn(): void {
    if (this.first < 0) this.readings.length = 0;
  }

  get bitsPerSecond(): number | null {
    const first = this.readings[this.first];
    const last = this.readings.at(-1)!;
    if (!first || last.at <= first.at) return null;
    const rate = (last.bytes - first.bytes) / (last.at - first.at);
    const ahead = (from: number, to: number) =>
      this.readings
        .filter((r) => r.at >= from && r.at <= to)
        .reduce((best, r) =>
          r.bytes - rate * r.at > best.bytes - rate * best.at ? r : best,
        );
    const start = ahead(first.at - this.spanMs, first.at + this.spanMs);
    const end = ahead(Math.max(start.at, last.at - this.spanMs), last.at);
    return end.at > start.at
      ? bitsPerSecond(end.bytes - start.bytes, end.at - start.at)
      : bitsPerSecond(last.bytes - first.bytes, last.at - first.at);
  }
}
