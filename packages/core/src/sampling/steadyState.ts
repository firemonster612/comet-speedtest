import type { SpeedWindow } from "../results/resultTypes";
import { percentile } from "./percentile";

interface RateWindow {
  durationMs: number;
  bps: number;
}

const PRE_COALESCE_AUTOCORR = -0.22;
const POST_COALESCE_AUTOCORR = -0.15;
const WELCH_MIN_REL_DIFF = 0.12;
const WELCH_BASE_T = 2.9;
const MAX_PREFIX_TRIM_FRAC = 0.55;
const MIN_POST_WINDOWS = 4;
const LOG_SCALE_FLOOR = 0.045;
const LOG_INLIER_INIT_K = 3.0;
const LOG_FLAT_INNER_K = 2.2;
const LOG_FLAT_OUTER_K = 3.8;

/**
 * Estimates steady-state throughput (bits/s) from measured windows:
 * 1. Strips leading zero-rate windows (e.g. long TTFB outlasting warmup).
 * 2. Coalesces adjacent pairs when negative lag-1 autocorrelation reveals
 *    coarse chunk boundaries oscillating across window edges (such as XHR).
 * 3. Trims prefix transients (TCP slow-start ramps and ISP PowerBoost bursts)
 *    with an autocorrelation-adjusted Welch change-point test, plus up to two
 *    shoulder windows on smooth slow-start curves.
 * 4. Gates localized outages and handover fades in log-rate space (where
 *    multiplicative wireless fading is symmetric) while computing the final
 *    duration-weighted average in linear bps to preserve unbiased arithmetic
 *    throughput.
 */
export function estimateSteadyState(windows: readonly SpeedWindow[]): number {
  if (windows.length === 0) {
    return 0;
  }

  const all: RateWindow[] = windows.map((window) => ({
    durationMs: Math.max(1, window.endedAtMs - window.startedAtMs),
    bps: window.averageBitsPerSecond,
  }));

  if (all.length <= 2) {
    return durationWeightedMean(all);
  }

  let firstPositive = 0;
  while (firstPositive < all.length && (all[firstPositive]?.bps ?? 0) <= 0) {
    firstPositive += 1;
  }
  if (firstPositive >= all.length) {
    return 0;
  }

  const tail = all.slice(firstPositive);
  let tailZeros = 0;
  for (let i = 0; i < tail.length; i += 1) {
    if ((tail[i]?.bps ?? 0) <= 0) {
      tailZeros += 1;
    }
  }
  // Only strip leading zeros when the remaining series is mostly active (startup TTFB delay);
  // keep leading zeros on sparse, bursty transfers so idle gaps are not inflated away.
  let work = firstPositive > 0 && tailZeros / tail.length < 0.25 ? tail : all;
  if (work.length <= 2) {
    return durationWeightedMean(work);
  }

  if (work.length >= 6 && lag1Autocorrelation(work) < PRE_COALESCE_AUTOCORR) {
    work = coalesceCoarseWindows(work);
  }

  const trimmed = trimPrefixTransient(work);
  const steady = coalesceCoarseWindows(trimmed);
  const estimate = logGatedLinearMean(steady);

  let minRate = all[0]!.bps;
  let maxRate = all[0]!.bps;
  for (let i = 1; i < all.length; i += 1) {
    const rate = all[i]!.bps;
    if (rate < minRate) {
      minRate = rate;
    }
    if (rate > maxRate) {
      maxRate = rate;
    }
  }
  return Math.max(minRate, Math.min(maxRate, estimate));
}

function durationWeightedMean(windows: readonly RateWindow[]): number {
  let weightedSum = 0;
  let totalDuration = 0;
  for (let i = 0; i < windows.length; i += 1) {
    const window = windows[i]!;
    weightedSum += window.bps * window.durationMs;
    totalDuration += window.durationMs;
  }
  return totalDuration > 0 ? weightedSum / totalDuration : 0;
}

function meanAndVariance(values: readonly number[]): {
  mean: number;
  variance: number;
} {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, variance: 0 };
  }
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += values[i]!;
  }
  const mean = sum / n;
  if (n === 1) {
    return { mean, variance: 0 };
  }
  let sq = 0;
  for (let i = 0; i < n; i += 1) {
    const diff = values[i]! - mean;
    sq += diff * diff;
  }
  return { mean, variance: sq / (n - 1) };
}

function lag1Autocorrelation(windows: readonly RateWindow[]): number {
  const rates = windows.map((window) => window.bps);
  return lag1AutocorrelationValues(rates);
}

function lag1AutocorrelationValues(rates: readonly number[]): number {
  const n = rates.length;
  if (n < 4) {
    return 0;
  }
  const { mean, variance } = meanAndVariance(rates);
  if (variance <= 0) {
    return 0;
  }
  let cov = 0;
  for (let i = 0; i < n - 1; i += 1) {
    cov += (rates[i]! - mean) * (rates[i + 1]! - mean);
  }
  return cov / ((n - 1) * variance);
}

function coalesceCoarseWindows(windows: readonly RateWindow[]): RateWindow[] {
  let current: RateWindow[] = [...windows];
  for (let pass = 0; pass < 2; pass += 1) {
    if (current.length < 4) {
      break;
    }
    if (lag1Autocorrelation(current) >= POST_COALESCE_AUTOCORR) {
      break;
    }
    const merged: RateWindow[] = [];
    for (let i = 0; i < current.length; i += 2) {
      const pair = current.slice(i, Math.min(current.length, i + 2));
      let durationMs = 0;
      for (let j = 0; j < pair.length; j += 1) {
        durationMs += pair[j]!.durationMs;
      }
      merged.push({ durationMs, bps: durationWeightedMean(pair) });
    }
    current = merged;
  }
  return current;
}

function trimPrefixTransient(work: readonly RateWindow[]): RateWindow[] {
  let bestScore = 0;
  let bestSplit = 0;
  let bestIsRampUp = false;
  const maxTrim = Math.min(
    work.length - MIN_POST_WINDOWS,
    Math.floor(work.length * MAX_PREFIX_TRIM_FRAC),
  );

  for (let split = 1; split <= maxTrim; split += 1) {
    const pre = work.slice(0, split).map((window) => window.bps);
    const post = work.slice(split).map((window) => window.bps);
    const a = meanAndVariance(pre);
    const b = meanAndVariance(post);
    if (b.mean <= 0) {
      continue;
    }

    const rPost = Math.max(0, Math.min(0.85, lag1AutocorrelationValues(post)));
    const essScale = (1 + rPost) / (1 - rPost);
    // An extreme upward buffer-fill burst (e.g. OS/proxy send-buffer stuffing
    // on a slow upload) has huge internal variance inside `pre`, which would
    // mask itself under standard Welch SE; test it against the plateau variance.
    const preVariance =
      pre.length > 1 && a.mean <= b.mean * 2.5 ? a.variance : b.variance;
    const se = Math.sqrt(
      (preVariance / pre.length + b.variance / post.length) * essScale,
    );
    const diff = Math.abs(a.mean - b.mean);
    const relDiff = diff / b.mean;
    const tStat = se > 0 ? diff / se : relDiff > WELCH_MIN_REL_DIFF ? 10 : 0;

    const postCv = Math.sqrt(b.variance) / b.mean;
    const requiredT = WELCH_BASE_T + Math.max(0, Math.min(postCv, 0.5) - 0.12) * 4;
    if (relDiff > WELCH_MIN_REL_DIFF && tStat > requiredT && tStat > bestScore) {
      bestScore = tStat;
      bestSplit = split;
      bestIsRampUp = a.mean < b.mean;
    }
  }

  // Smooth exponential slow-start curves place the Welch argmax on the knee;
  // advance past up to two shoulder windows still meaningfully below plateau.
  if (bestSplit > 0 && bestIsRampUp) {
    for (
      let step = 0;
      step < 2 && work.length - bestSplit > MIN_POST_WINDOWS;
      step += 1
    ) {
      const rest = work.slice(bestSplit + 1).map((window) => window.bps);
      const { mean, variance } = meanAndVariance(rest);
      const sd = Math.sqrt(variance);
      if (work[bestSplit]!.bps < mean - Math.max(sd * 1.1, mean * 0.04)) {
        bestSplit += 1;
      } else {
        break;
      }
    }
  }

  return work.slice(bestSplit);
}

function logGatedLinearMean(steady: readonly RateWindow[]): number {
  let zeroCount = 0;
  const logRates: number[] = [];
  for (let i = 0; i < steady.length; i += 1) {
    const bps = steady[i]!.bps;
    if (bps > 0) {
      logRates.push(Math.log(bps));
    } else {
      zeroCount += 1;
    }
  }
  if (logRates.length === 0) {
    return 0;
  }
  // Only drop zero-rate windows when they are rare (a brief micro-outage).
  // When > 25% of steady windows are zero (slow/buffer-stalled uploads or
  // coarse chunk gaps), zeros represent real idle time between deliveries.
  if (zeroCount > steady.length * 0.25) {
    return durationWeightedMean(steady);
  }

  const logMed = percentile(logRates, 50);
  const logMad = percentile(
    logRates.map((rate) => Math.abs(rate - logMed)),
    50,
  );
  const logScale = Math.max(1.4826 * logMad, LOG_SCALE_FLOOR);

  let center = Math.exp(logMed);
  let initNum = 0;
  let initDen = 0;
  for (let i = 0; i < steady.length; i += 1) {
    const window = steady[i]!;
    if (
      window.bps > 0 &&
      Math.abs(Math.log(window.bps) - logMed) <= LOG_INLIER_INIT_K * logScale
    ) {
      initNum += window.bps * window.durationMs;
      initDen += window.durationMs;
    }
  }
  if (initDen > 0) {
    center = initNum / initDen;
  }

  const taperSpan = LOG_FLAT_OUTER_K - LOG_FLAT_INNER_K;
  for (let iter = 0; iter < 4; iter += 1) {
    const logCenter = Math.log(Math.max(1e-9, center));
    let num = 0;
    let den = 0;
    for (let i = 0; i < steady.length; i += 1) {
      const window = steady[i]!;
      if (window.bps <= 0) {
        continue;
      }
      const u = Math.abs(Math.log(window.bps) - logCenter) / logScale;
      let mWeight = 1;
      if (u >= LOG_FLAT_OUTER_K) {
        mWeight = 0;
      } else if (u > LOG_FLAT_INNER_K) {
        const t = (u - LOG_FLAT_INNER_K) / taperSpan;
        const oneMinusT2 = 1 - t * t;
        mWeight = oneMinusT2 * oneMinusT2;
      }
      const weight = window.durationMs * mWeight;
      num += window.bps * weight;
      den += weight;
    }
    if (den > 0) {
      center = num / den;
    }
  }

  return center;
}
