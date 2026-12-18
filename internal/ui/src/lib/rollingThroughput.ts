import type { SpeedSample } from "@comet-speedtest/core";
import { percentile } from "@comet-speedtest/core/diagnostics";

const LIVE_THROUGHPUT_PERCENTILE = 75;

export function rollingPercentileBitsPerSecond(
  samples: readonly SpeedSample[],
  phase: SpeedSample["phase"],
  windowSize: number,
): number | null {
  const limit = Math.max(1, Math.floor(windowSize));
  const recent: number[] = [];
  for (let i = samples.length - 1; i >= 0 && recent.length < limit; i -= 1) {
    const sample = samples[i] as SpeedSample;
    if (sample.phase === phase) {
      recent.push(sample.bitsPerSecond);
    }
  }
  if (recent.length === 0) {
    return null;
  }
  return percentile(recent, LIVE_THROUGHPUT_PERCENTILE);
}
