import type { NormalizedSamplingConfig } from "../config";
import type { SpeedSample } from "../results/resultTypes";
import { finalBitsPerSecond } from "./windows";

// Short bins can alternate between one burst and two on long paths.
// Leave room for ten round trips after the last whole warmup bin.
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
      warmup < config.capMs ? Math.max(config.capMs, warmup + tenRtts) : config.capMs,
  };
}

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
  return slope < -1.96 * se && slope * (n - 1) < -0.05 * mean;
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
  return "stable";
}
