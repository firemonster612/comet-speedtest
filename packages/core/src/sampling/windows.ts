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

/**
 * Receiver holdback workaround: how far each end of a rate window may move to
 * skip data that loss recovery held back from in-order counts, which lag the
 * wire for one or two round trips. Delete once every count includes SACKed
 * data, as download receipts do.
 */
export function holdbackSpanMs(idleRttMs: number): number {
  return Math.max(500, Math.ceil(3 * idleRttMs));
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

  /** `measured` is false for readings before the window. */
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
    return this.rate(true);
  }

  /** Bytes counted from the first reading to the last. */
  get countedBytes(): number {
    const first = this.readings[0];
    return first ? this.readings.at(-1)!.bytes - first.bytes : 0;
  }

  /** The rate from the first reading, measured or not, to the last, no edge moved. */
  get plainBitsPerSecond(): number | null {
    const first = this.readings[0];
    const last = this.readings.at(-1)!;
    if (!first || last.at <= first.at) return null;
    return bitsPerSecond(last.bytes - first.bytes, last.at - first.at);
  }

  /**
   * The rate to the last reading, for a run the time budget cut short: only
   * the start moves, so a clipped rate cycle still counts whole.
   */
  get clippedBitsPerSecond(): number | null {
    return this.rate(false);
  }

  private rate(moveEnd: boolean): number | null {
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
    const end = moveEnd
      ? ahead(Math.max(start.at, last.at - this.spanMs), last.at)
      : last;
    return end.at > start.at
      ? bitsPerSecond(end.bytes - start.bytes, end.at - start.at)
      : bitsPerSecond(last.bytes - first.bytes, last.at - first.at);
  }
}
