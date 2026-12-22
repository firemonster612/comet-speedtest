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
/**
 * A line is slow under one block a bin, for bins of at least this long: 4 Mbit/s
 * at the defaults, less on long paths' wider bins. A bin that size holds a few
 * dozen packets, so counts move in lumps. A shorter configured bin doesn't make
 * more lines slow.
 */
const SLOW_BIN_MS = 500;
/** Levels compared across a phase also span at least this long. */
const LEVEL_MS = 700;
/** Levels this far apart are a change of the line's rate. */
const LEVEL_GAP = 0.15;
/** An upload's bins are noisier: its falls need more. */
const UPLOAD_FALL_GAP = 0.25;
/**
 * Latency this far above idle shows a full queue. Recorded falls on policed or
 * lossy lines added 23 ms at most, and on satellite and cellular lines 45 ms
 * or more.
 */
const QUEUE_MS = 30;
/** What arrives this far under warmup's rate are stragglers of a stalled transfer. */
const STALLED_SHARE = 0.01;
/** A shorter pause lies between two arrivals. */
const SILENT_MS = 450;
/** Over this long, the measured mean's movement tells a slow change. */
export const SETTLE_MS = 3000;
/** A phase runs on while its mean moves by more than this share, and stops once it holds. */
const MOVING_SHARE = 0.02;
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

export function slowRate(rate: number | null, intervalMs: number): boolean {
  const binMs = Math.max(SLOW_BIN_MS, intervalMs);
  return rate !== null && (rate * binMs) / 8000 < BLOCK_BYTES;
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

const total = (bins: readonly SpeedSample[]) =>
  bins.reduce((sum, bin) => sum + bin.bytes, 0);

const rate = (block: Block) => (block.bytes * 8000) / block.durationMs;

/** The mean rate of the bins, warmup or not. */
export const mean = (bins: readonly SpeedSample[]) =>
  finalBitsPerSecond(bins.map((bin) => ({ ...bin, warmup: false })));

/**
 * The rate of a phase cut short in warmup: what came after slow start, once that
 * fills a bin. The last one may be a sliver that holds a single burst.
 */
export function warmupRate(
  samples: readonly SpeedSample[],
  afterRamp: readonly SpeedSample[],
  intervalMs: number,
): number {
  const ms = afterRamp.reduce((sum, bin) => sum + bin.durationMs, 0);
  return mean(ms >= intervalMs ? afterRamp : samples);
}

/**
 * Whether nothing but stragglers arrived since warmup: a stop in it, or every
 * connection stalled. A server reading taken after warmup can still end inside
 * it, and one that crosses out of it still carries warmup's rate.
 */
export function stalled(
  samples: readonly SpeedSample[],
  warmupEndsAt: number,
  bitsPerSecond: number,
): boolean {
  const late = samples.filter((sample) => sample.endedAtMs > warmupEndsAt);
  const clear = late.filter((sample) => sample.startedAtMs >= warmupEndsAt);
  const since = finalBitsPerSecond(clear.length > 0 ? clear : late);
  const warmup = mean(samples.filter((sample) => sample.warmup));
  return Math.min(bitsPerSecond, since) <= STALLED_SHARE * warmup;
}

export const endOf = (samples: readonly SpeedSample[]) =>
  samples.at(-1)?.endedAtMs ?? -Infinity;

/** Bins at or under this rate are silence. */
const silentRate = (samples: readonly SpeedSample[]) =>
  STALLED_SHARE * mean(samples.filter((bin) => bin.warmup));

/** Whether the line dropped out in its measured bins: no decline falls to nothing. */
function droppedOut(samples: readonly SpeedSample[]): boolean {
  const heard = silentRate(samples);
  return samples.some((bin) => !bin.warmup && bin.bitsPerSecond <= heard);
}

/**
 * The bins before the silence a line died in, without the one it began in.
 * Bursts and slow lines leave gaps too, so a silence lasts at least twice as
 * long as any gap before it. All bins if less than half the data came before,
 * or under one block in all: then nothing tells.
 */
export function untilSilence(samples: SpeedSample[]): SpeedSample[] {
  const heard = silentRate(samples);
  let last = 0;
  let gapMs = 0;
  let longestMs = SILENT_MS / 2;
  for (const [i, bin] of samples.entries()) {
    if (bin.bitsPerSecond > heard) {
      longestMs = Math.max(longestMs, gapMs);
      gapMs = 0;
      last = i;
    } else gapMs += bin.durationMs;
  }
  const kept = samples.slice(0, last);
  const died = gapMs >= 2 * longestMs && total(samples) >= BLOCK_BYTES;
  return died && 2 * total(kept) > total(samples) ? kept : samples;
}

/** Mean rate of the second half of the measured span; Infinity without one. */
export function latestLevel(samples: readonly SpeedSample[]): number {
  // The stop can leave an empty sliver of a bin.
  const end = endOf(samples.filter((sample) => sample.bytes > 0));
  const measured = samples.filter(
    (sample) => !sample.warmup && sample.endedAtMs <= end,
  );
  const first = measured[0];
  const last = measured.at(-1);
  if (!first || !last) return Infinity;
  const middle = (first.startedAtMs + last.endedAtMs) / 2;
  const late = measured.filter((sample) => sample.startedAtMs >= middle);
  return late.length > 0 ? finalBitsPerSecond(late) : Infinity;
}

const levels = (samples: readonly SpeedSample[]) =>
  blocks(samples, BLOCK_BYTES, LEVEL_MS).map(rate);

/** What the rest of the test says about the line a phase measures. */
export interface LineEvidence {
  /** This phase's own bins can show a change. */
  shows: boolean;
  /** The other direction already showed one. */
  told: boolean;
  /** Median latency under load above idle, once measured. */
  queueMs: number;
  /** Slow start takes about ten of these. */
  idleRttMs: number;
}

/**
 * Whether the line's rate changes slowly (a satellite handover, a busy cell).
 * A steady line's rate doesn't rise after slow start and stay there: a packet
 * that arrives late lowers one level and raises the next, which then drops back,
 * so a rise counts unless the level after it drops back. It can fall: a policer's
 * burst ends, or loss sets the speed. But neither fills a queue, as a line that
 * slowed down does. Slow start never outruns the line, so a fall from the ramp
 * counts too. A line that both rose and fell "swings"; one that "changes" may
 * have its next step still ahead. One that only "falls" may be a shaper whose
 * burst ended, with the line's own rate after it.
 */
export function lineChange(
  phase: ThroughputPhase,
  ramp: readonly SpeedSample[],
  samples: readonly SpeedSample[],
  { shows, told, queueMs }: Omit<LineEvidence, "idleRttMs">,
): "swings" | "changes" | "falls" | null {
  const fallGap = phase === "download" ? LEVEL_GAP : UPLOAD_FALL_GAP;
  let low = Infinity;
  let high = Math.max(0, ...levels(ramp));
  let rose = false;
  let fell = false;
  const seen = shows ? levels(samples) : [];
  for (const [i, level] of seen.entries()) {
    rose ||= Math.min(level, seen[i + 1] ?? level) >= (1 + LEVEL_GAP) * low;
    fell ||= level <= (1 - fallGap) * high;
    low = Math.min(low, level);
    high = Math.max(high, level);
  }
  if (rose && fell) return "swings";
  if (told || rose) return "changes";
  return fell && queueMs >= QUEUE_MS ? "falls" : null;
}

/**
 * Whether the line ran at another level during warmup, after the ramp, than in
 * the measured bins. "above" with a falling measured rate is a decline that
 * began in warmup: slow start overshooting a lossy line, or a policer's burst.
 */
export function warmupLevel(
  samples: readonly SpeedSample[],
  gap: number,
): "above" | "below" | null {
  const measured = finalBitsPerSecond(samples);
  if (!(measured > 0)) return null;
  const warmup = levels(samples.filter((sample) => sample.warmup));
  if (warmup.some((level) => level < (1 - gap) * measured)) return "below";
  if (warmup.some((level) => level > (1 + gap) * measured)) return "above";
  return null;
}

/**
 * Whether the line fell since warmup without dropping out. Without a queue,
 * that's slow start overshooting a lossy line, or a policer's burst: it settles
 * on its own.
 */
export function fellBack(samples: readonly SpeedSample[], gap: number): boolean {
  return !droppedOut(samples) && warmupLevel(samples, gap) === "above";
}

/**
 * The running mean of the bins moved over the last few seconds by
 * more than `MOVING_SHARE` of it and more than block-to-block noise explains. A
 * steady line holds still, and a cycle much shorter than the window barely
 * moves it; a step inside the window or a slow cycle moves it a lot. Too few
 * blocks to tell (a slow line) count as still.
 */
export function moving(samples: readonly SpeedSample[]): boolean {
  const measured = blocks(samples);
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
    MOVING_SHARE * latest,
    (SETTLE_ERRORS * noise) / Math.sqrt(measured.length),
  );
  return Math.max(...means) - Math.min(...means) > allowed;
}
