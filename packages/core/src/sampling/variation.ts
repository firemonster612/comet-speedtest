import type { SpeedSample } from "../results/resultTypes";
import { finalBitsPerSecond } from "./windows";

// Rate cycles slower than a phase (satellite handovers, a busy cell) make any
// short slice wrong by the cycle's swing. These checks read that from the bins,
// without knowing the cycle, so the phase can run until its mean holds still.

/**
 * Bins compared for variation hold at least this much. On a slow line a bin
 * holds a few dozen packets, and one held back for a resend swings it by half.
 */
const BLOCK_BYTES = 250_000;
/** Warmup blocks also span at least this long. */
const WARMUP_BLOCK_MS = 700;
/** A warmup block this far from the measured rate shows the line moved. */
const LEVEL_GAP = 0.15;
/** A measured mean that moved less than this share... */
const SETTLE_TOLERANCE = 0.02;
/** ...over this long has settled. */
const SETTLE_MS = 3000;
/** Or less than this many standard errors of a block, whichever is wider. */
const SETTLE_ERRORS = 2;

interface Block {
  endedAtMs: number;
  bytes: number;
  durationMs: number;
}

/** Consecutive bins merged until each block holds `minBytes` and `minMs`. */
export function blocks(
  samples: readonly Pick<SpeedSample, "endedAtMs" | "durationMs" | "bytes">[],
  minBytes = BLOCK_BYTES,
  minMs = 0,
): Block[] {
  const merged: Block[] = [];
  let bytes = 0;
  let ms = 0;
  for (const sample of samples) {
    bytes += sample.bytes;
    ms += sample.durationMs;
    if (bytes >= minBytes && ms >= minMs && ms > 0) {
      merged.push({ endedAtMs: sample.endedAtMs, bytes, durationMs: ms });
      bytes = ms = 0;
    }
  }
  return merged;
}

const rate = (block: Block) => (block.bytes * 8000) / block.durationMs;

/**
 * Whether the line ran at another level during warmup, after the ramp, than in
 * the measured bins. "above" with a falling measured rate is a decline that
 * began in warmup: slow start overshooting a lossy line, or a policer's burst.
 */
export function warmupLevel(
  samples: readonly SpeedSample[],
  rampMs: number,
): "above" | "below" | null {
  const measured = finalBitsPerSecond(samples);
  const first = samples[0];
  if (!(measured > 0) || !first) return null;
  const warmup = samples.filter(
    (sample) => sample.warmup && sample.startedAtMs >= first.startedAtMs + rampMs,
  );
  const levels = blocks(warmup, BLOCK_BYTES, WARMUP_BLOCK_MS).map(rate);
  if (levels.some((level) => level < (1 - LEVEL_GAP) * measured)) return "below";
  if (levels.some((level) => level > (1 + LEVEL_GAP) * measured)) return "above";
  return null;
}

/**
 * The running mean of the measured bins still moves: over the last few
 * seconds it changed by more than 2% and by more than block-to-block noise
 * explains. A steady line or a cycle much shorter than the window holds still;
 * a step inside the window, or a slow cycle, keeps moving it. Too few blocks to
 * tell (a slow line) count as still.
 */
export function moving(samples: readonly SpeedSample[]): boolean {
  const measured = blocks(samples.filter((sample) => !sample.warmup));
  if (measured.length < 3) return false;
  const rates = measured.map(rate);
  // Steps move few neighbours, so the median gap between neighbours is noise.
  const gaps = rates
    .slice(1)
    .map((value, i) => Math.abs(value - rates[i]!))
    .sort((a, b) => a - b);
  const noise = gaps[Math.floor(gaps.length / 2)]! / 0.954;
  const end = measured.at(-1)!.endedAtMs;
  const means: number[] = [];
  let bytes = 0;
  let ms = 0;
  for (const block of measured) {
    bytes += block.bytes;
    ms += block.durationMs;
    if (block.endedAtMs >= end - SETTLE_MS) means.push((bytes * 8000) / ms);
  }
  const latest = means.at(-1)!;
  const allowed = Math.max(
    SETTLE_TOLERANCE * latest,
    (SETTLE_ERRORS * noise) / Math.sqrt(measured.length),
  );
  return Math.max(...means) - Math.min(...means) > allowed;
}
