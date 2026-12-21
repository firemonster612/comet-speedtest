import type { SpeedSample } from "../results/resultTypes";
import { finalBitsPerSecond } from "./windows";

// Rate cycles slower than a phase (satellite handovers, a busy cell) make any
// short slice wrong by the cycle's swing. These checks find such a line from
// its bins, without knowing the cycle, so the phase can run longer.

/**
 * Bins compared for variation hold at least this much. On a slow line a bin
 * holds a few dozen packets, and one held back for a resend swings it by half.
 */
const BLOCK_BYTES = 250_000;
/** Warmup blocks also span at least this long. */
const WARMUP_BLOCK_MS = 700;
/** A warmup block this far from the measured rate shows the line moved. */
const LEVEL_GAP = 0.15;
/** Measured halves this far apart show a change slower than the window. */
const MEASURED_SPLIT = 0.05;
/** The same over the whole transfer after the ramp, which spans more cycle. */
const TRANSFER_SPLIT = 0.1;
/** An extended phase ends once its mean held within this share... */
const SETTLE_TOLERANCE = 0.02;
/** ...for this long. */
const SETTLE_MS = 3000;

interface Block {
  startedAtMs: number;
  endedAtMs: number;
  bitsPerSecond: number;
}

/** Consecutive bins merged until each block holds `minBytes` and `minMs`. */
export function blocks(
  samples: readonly Pick<
    SpeedSample,
    "startedAtMs" | "endedAtMs" | "durationMs" | "bytes"
  >[],
  minBytes = BLOCK_BYTES,
  minMs = 0,
): Block[] {
  const merged: Block[] = [];
  let start: number | null = null;
  let bytes = 0;
  let ms = 0;
  for (const sample of samples) {
    start ??= sample.startedAtMs;
    bytes += sample.bytes;
    ms += sample.durationMs;
    if (bytes >= minBytes && ms >= minMs && ms > 0) {
      merged.push({
        startedAtMs: start,
        endedAtMs: sample.endedAtMs,
        bitsPerSecond: (bytes * 8000) / ms,
      });
      start = null;
      bytes = ms = 0;
    }
  }
  return merged;
}

function split(merged: readonly Block[]): number {
  if (merged.length < 4) return 0;
  const middle = Math.floor(merged.length / 2);
  const mean = (part: readonly Block[]) =>
    part.reduce((sum, b) => sum + b.bitsPerSecond, 0) / part.length;
  const whole = mean(merged);
  return whole > 0
    ? Math.abs(mean(merged.slice(0, middle)) - mean(merged.slice(middle))) / whole
    : 0;
}

/**
 * Whether the line ran at another level during warmup, after the ramp, than in
 * the measured bins. "below" means it rose since, which a burst allowance (a
 * policer's opening burst) never does.
 */
export function warmupLevel(
  samples: readonly SpeedSample[],
  rampMs: number,
): "above" | "below" | null {
  const rate = finalBitsPerSecond(samples);
  const first = samples[0];
  if (!(rate > 0) || !first) return null;
  const warmup = samples.filter(
    (sample) => sample.warmup && sample.startedAtMs >= first.startedAtMs + rampMs,
  );
  const levels = blocks(warmup, BLOCK_BYTES, WARMUP_BLOCK_MS).map(
    (b) => b.bitsPerSecond,
  );
  if (levels.some((level) => level < (1 - LEVEL_GAP) * rate)) return "below";
  if (levels.some((level) => level > (1 + LEVEL_GAP) * rate)) return "above";
  return null;
}

/**
 * The rate changed more slowly than the measured window can average: its
 * halves differ, and so do the halves of the transfer after the ramp. A cycle
 * of a few seconds averages out within each half; a policer's opening burst
 * sits before the measured bins.
 */
export function slowVariation(
  samples: readonly SpeedSample[],
  rampMs: number,
): boolean {
  const first = samples[0];
  if (!first) return false;
  const measured = samples.filter((sample) => !sample.warmup);
  const transfer = samples.filter(
    (sample) => sample.startedAtMs >= first.startedAtMs + rampMs,
  );
  return (
    split(blocks(measured)) > MEASURED_SPLIT && split(blocks(transfer)) > TRANSFER_SPLIT
  );
}

/**
 * The running mean of the measured bins held still over the last few seconds,
 * all of them measured after `sinceMs` (when the phase was extended).
 */
export function settled(samples: readonly SpeedSample[], sinceMs: number): boolean {
  const measured = samples.filter((sample) => !sample.warmup);
  const last = measured.at(-1);
  if (!last || last.endedAtMs - sinceMs < SETTLE_MS) return false;
  const means: number[] = [];
  let bytes = 0;
  let ms = 0;
  for (const sample of measured) {
    bytes += sample.bytes;
    ms += sample.durationMs;
    if (sample.endedAtMs >= last.endedAtMs - SETTLE_MS) means.push(bytes / ms);
  }
  return Math.max(...means) - Math.min(...means) <= SETTLE_TOLERANCE * means.at(-1)!;
}
