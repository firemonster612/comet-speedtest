import type { SpeedSample } from "@comet-speedtest/core";

/** How much recent traffic one live reading averages over. */
const LIVE_WINDOW_MS = 1500;

/**
 * The live readout for a phase: throughput over the trailing ~1.5 s (total
 * bytes over total time, so one noisy sample barely moves it), never shown
 * lower than it has already been this phase. The number climbs while the
 * connection ramps up and levels off once it's steady, instead of bouncing
 * with every sample. Display only: the phase's result comes from the engine.
 */
export function liveBitsPerSecond(
  samples: readonly SpeedSample[],
  phase: SpeedSample["phase"],
): number | null {
  const own = samples.filter((sample) => sample.phase === phase);
  let peak: number | null = null;
  for (let end = 0; end < own.length; end += 1) {
    let bytes = 0;
    let durationMs = 0;
    for (let i = end; i >= 0 && durationMs < LIVE_WINDOW_MS; i -= 1) {
      const sample = own[i] as SpeedSample;
      bytes += sample.bytes;
      durationMs += sample.durationMs;
    }
    if (durationMs > 0) {
      const bps = (bytes * 8 * 1000) / durationMs;
      peak = peak === null ? bps : Math.max(peak, bps);
    }
  }
  return peak;
}
