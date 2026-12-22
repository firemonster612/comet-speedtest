import type { NormalizedSamplingConfig } from "../config";
import type { SpeedSample } from "../results/resultTypes";
import { finalBitsPerSecond } from "./windows";

// Short bins can alternate between one burst and two on long paths. Measure
// at least ten round trips after the last whole warmup bin, and allow thirty:
// a 300 ms upload takes seconds to fill the line and sends 3 s requests.
export function samplingForPath(
  config: NormalizedSamplingConfig,
  idleRttMs: number,
): NormalizedSamplingConfig {
  const intervalMs = Math.max(config.intervalMs, Math.ceil(2 * idleRttMs));
  const warmup = Math.ceil(config.warmupMs / intervalMs) * intervalMs;
  const tenRtts = Math.ceil(10 * idleRttMs);
  return {
    ...config,
    intervalMs,
    minMeasuredMs: Math.max(config.minMeasuredMs, tenRtts),
    capMs:
      warmup < config.capMs
        ? Math.max(config.capMs, warmup + 3 * tenRtts)
        : config.capMs,
  };
}

// Two-sided 95% points of Student's t for 1, 2, ... degrees of freedom. A phase
// has few bins: the normal 1.96 called 14% of steady three-bin lines falling.
const T95 = [12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];

// Least-squares regression of bin rate against bin number. A significant
// negative slope must also predict a drop of more than 5% of the mean.
function falling(samples: readonly SpeedSample[]): boolean {
  const n = samples.length;
  let total = 0;
  let weighted = 0;
  let squares = 0;
  for (const [index, sample] of samples.entries()) {
    const rate = sample.bitsPerSecond;
    total += rate;
    weighted += (index + 1) * rate;
    squares += rate * rate;
  }
  const mean = total / n;
  const xx = (n * (n * n - 1)) / 12;
  const xy = weighted - ((n + 1) * total) / 2;
  const yy = Math.max(0, squares - total * mean);
  const slope = xy / xx;
  const se = Math.sqrt(Math.max(0, yy - xy * slope) / ((n - 2) * xx));
  return slope < -(T95[n - 3] ?? 2.1) * se && slope * (n - 1) < -0.05 * mean;
}

// Population coefficient of variation across the measured bin rates.
export function rateVariability(rates: readonly number[]) {
  const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
  if (!(mean > 0)) return { cv: null, variable: false };
  const squares = rates.reduce((sum, rate) => sum + (rate - mean) ** 2, 0);
  const cv = Math.sqrt(squares / rates.length) / mean;
  return { cv, variable: cv > 0.05 };
}

export function assessRates(
  samples: readonly SpeedSample[],
  config: NormalizedSamplingConfig,
): "trend" | "stable" | null {
  const measured = samples.filter((sample) => !sample.warmup);
  const n = measured.length;
  if (n < 3 || measured.reduce((ms, s) => ms + s.durationMs, 0) < config.minMeasuredMs)
    return null;
  if (falling(measured)) return "trend";
  const latest = finalBitsPerSecond(measured);
  if (n < config.stableBins || latest <= 0) return null;
  for (let i = 1; i < config.stableBins; i++) {
    const earlier = finalBitsPerSecond(measured.slice(0, -i));
    if (Math.abs(earlier - latest) > config.tolerance * latest) return null;
  }
  // Cumulative estimates can converge while individual bins still swing.
  return rateVariability(measured.map((sample) => sample.bitsPerSecond)).variable
    ? null
    : "stable";
}
