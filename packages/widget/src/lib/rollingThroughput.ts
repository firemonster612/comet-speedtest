import type { SpeedSample } from "@comet-speedtest/core";

/** How much recent traffic one live reading averages over. */
const LIVE_WINDOW_MS = 1500;

/**
 * The live readout's target for a phase: throughput over the trailing ~1.5 s
 * (total bytes over total time, so one noisy sample barely moves it). The meter
 * eases toward it (`useCountUp`). Display only: the phase's result comes from
 * the engine.
 */
export function liveBitsPerSecond(
  samples: readonly SpeedSample[],
  phase: SpeedSample["phase"],
): number | null {
  let bytes = 0;
  let durationMs = 0;
  for (let i = samples.length - 1; i >= 0 && durationMs < LIVE_WINDOW_MS; i -= 1) {
    const sample = samples[i] as SpeedSample;
    if (sample.phase === phase) {
      bytes += sample.bytes;
      durationMs += sample.durationMs;
    }
  }
  return durationMs > 0 ? (bytes * 8 * 1000) / durationMs : null;
}
