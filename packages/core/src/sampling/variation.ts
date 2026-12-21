import type { SpeedSample } from "../results/resultTypes";
import { finalBitsPerSecond } from "./windows";

// Rate cycles slower than a phase (satellite handovers, a busy cell) make any
// short slice wrong by the cycle's swing. These checks find such a line from
// its bins, without knowing the cycle, so the phase can run longer.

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

function mean(samples: readonly SpeedSample[], from: number, to: number): number {
  let bits = 0;
  let ms = 0;
  for (const sample of samples) {
    const overlap = Math.min(to, sample.endedAtMs) - Math.max(from, sample.startedAtMs);
    if (overlap <= 0) continue;
    bits += sample.bitsPerSecond * overlap;
    ms += overlap;
  }
  return ms > 0 ? bits / ms : 0;
}

function split(samples: readonly SpeedSample[]): number {
  if (samples.length < 2) return 0;
  const start = samples[0]!.startedAtMs;
  const end = samples.at(-1)!.endedAtMs;
  const middle = (start + end) / 2;
  const whole = mean(samples, start, end);
  return whole > 0
    ? Math.abs(mean(samples, start, middle) - mean(samples, middle, end)) / whole
    : 0;
}

/** Warmup bins after the ramp: whole blocks of at least a second each. */
function warmupBlocks(samples: readonly SpeedSample[], rampMs: number): number[] {
  const first = samples[0];
  if (!first) return [];
  const blocks: number[] = [];
  let bits = 0;
  let ms = 0;
  for (const sample of samples) {
    if (!sample.warmup || sample.startedAtMs < first.startedAtMs + rampMs) continue;
    bits += sample.bitsPerSecond * sample.durationMs;
    ms += sample.durationMs;
    if (ms >= 1000) {
      blocks.push(bits / ms);
      bits = ms = 0;
    }
  }
  return blocks;
}

/**
 * Whether the line ran at another level during warmup than in the measured
 * bins. "below" means it rose since, which a burst allowance (a policer's
 * opening burst) never does.
 */
export function warmupLevel(
  samples: readonly SpeedSample[],
  rampMs: number,
): "above" | "below" | null {
  const rate = finalBitsPerSecond(samples);
  if (!(rate > 0)) return null;
  const blocks = warmupBlocks(samples, rampMs);
  if (blocks.some((block) => block < (1 - LEVEL_GAP) * rate)) return "below";
  if (blocks.some((block) => block > (1 + LEVEL_GAP) * rate)) return "above";
  return null;
}

/**
 * The rate changed more slowly than the measured window can average: its
 * halves differ, and so do the halves of the transfer after the ramp. A cycle
 * of a few seconds averages out within each half; a policer's opening burst
 * sits before the measured bins.
 */
export function slowVariation(samples: readonly SpeedSample[], rampMs: number): boolean {
  const first = samples[0];
  if (!first) return false;
  const measured = samples.filter((sample) => !sample.warmup);
  const transfer = samples.filter(
    (sample) => sample.startedAtMs >= first.startedAtMs + rampMs,
  );
  return split(measured) > MEASURED_SPLIT && split(transfer) > TRANSFER_SPLIT;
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
