import type { SpeedSample, ThroughputPhase } from "../results/resultTypes";
import { finalBitsPerSecond } from "./windows";

// Rate cycles slower than a phase (satellite handovers, a busy cell) make any
// short slice wrong by the cycle's swing. These checks read that from the bins,
// without knowing the cycle, so the phase can run until its mean holds still.

/**
 * Bins compared for variation hold at least this much. On a slow line a bin
 * holds a few dozen packets, and one held back for a resend swings it by half.
 */
export const BLOCK_BYTES = 250_000;
/** Warmup blocks also span at least this long. */
const WARMUP_BLOCK_MS = 700;
/** Over this long, the measured mean's movement tells a slow change. */
export const SETTLE_MS = 3000;
/** Movement allowed beyond this many standard errors of a block. */
const SETTLE_ERRORS = 3;

/**
 * Whether bins can show a slow rate change. On long paths upload request
 * cycles vary even on a steady line, so there an upload is neither flagged
 * as varied nor extended.
 */
export function variationShows(phase: ThroughputPhase, idleRttMs: number): boolean {
  return phase === "download" || idleRttMs < 100;
}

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

/** Mean rate of the second half of the measured span; Infinity without one. */
export function latestLevel(samples: readonly SpeedSample[]): number {
  const measured = samples.filter((sample) => !sample.warmup);
  const first = measured[0];
  const last = measured.at(-1);
  if (!first || !last) return Infinity;
  const middle = (first.startedAtMs + last.endedAtMs) / 2;
  const late = measured.filter((sample) => sample.startedAtMs >= middle);
  return late.length > 0 ? finalBitsPerSecond(late) : Infinity;
}

/**
 * Whether the line ran at another level during warmup, after the ramp, than in
 * the measured bins. "above" with a falling measured rate is a decline that
 * began in warmup: slow start overshooting a lossy line, or a policer's burst.
 */
export function warmupLevel(
  samples: readonly SpeedSample[],
  rampMs: number,
  gap: number,
): "above" | "below" | null {
  const measured = finalBitsPerSecond(samples);
  const first = samples[0];
  if (!(measured > 0) || !first) return null;
  const warmup = samples.filter(
    (sample) => sample.warmup && sample.startedAtMs >= first.startedAtMs + rampMs,
  );
  const levels = blocks(warmup, BLOCK_BYTES, WARMUP_BLOCK_MS).map(rate);
  if (levels.some((level) => level < (1 - gap) * measured)) return "below";
  if (levels.some((level) => level > (1 + gap) * measured)) return "above";
  return null;
}

/**
 * The running mean of the measured bins moved over the last few seconds by
 * more than `share` of it and more than block-to-block noise explains. A
 * steady line holds still, and a cycle much shorter than the window barely
 * moves it; a step inside the window or a slow cycle moves it a lot. Too few
 * blocks to tell (a slow line) count as still.
 */
export function moving(samples: readonly SpeedSample[], share: number): boolean {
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
    share * latest,
    (SETTLE_ERRORS * noise) / Math.sqrt(measured.length),
  );
  return Math.max(...means) - Math.min(...means) > allowed;
}
