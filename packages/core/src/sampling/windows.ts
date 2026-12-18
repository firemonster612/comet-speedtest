import type { NormalizedSamplingConfig } from "@comet-speedtest/config";

import type { SpeedSample, SpeedWindow, ThroughputPhase } from "../results/resultTypes";
import { percentile } from "./percentile";
import { bitsPerSecond } from "./sampleCollector";
import { estimateSteadyState } from "./steadyState";

export function buildWindows(
  phase: ThroughputPhase,
  samples: readonly SpeedSample[],
  config: NormalizedSamplingConfig,
): SpeedWindow[] {
  const windows: SpeedWindow[] = [];
  const chunkSize = config.samplesPerWindow;
  const total = samples.length;

  for (let start = 0; start < total; start += chunkSize) {
    const end = Math.min(total, start + chunkSize);
    const sampleCount = end - start;
    if (
      sampleCount < chunkSize &&
      sampleCount / chunkSize < config.includePartialWindowAtLeastRatio
    ) {
      continue;
    }
    // Total bytes over total time, so a late timer's long sample weighs more
    // than a short one instead of each sample's rate counting equally.
    let bytes = 0;
    let durationMs = 0;
    const sampleIndexes = new Array<number>(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      const sample = samples[start + i] as SpeedSample;
      bytes += sample.bytes;
      durationMs += sample.durationMs;
      sampleIndexes[i] = start + i;
    }
    const index = windows.length;
    windows.push({
      phase,
      index,
      sampleCount,
      startedAtMs: samples[start]?.startedAtMs ?? 0,
      endedAtMs: samples[end - 1]?.endedAtMs ?? 0,
      averageBitsPerSecond: bitsPerSecond(bytes, durationMs),
      sampleIndexes,
      warmup: index < config.warmupWindowCount,
    });
  }
  return windows;
}

export function finalBitsPerSecond(
  windows: readonly SpeedWindow[],
  config: NormalizedSamplingConfig,
): number {
  const measured: SpeedWindow[] = [];
  const limit = config.measuredWindowCount;
  for (let i = 0; i < windows.length && measured.length < limit; i += 1) {
    const window = windows[i] as SpeedWindow;
    if (!window.warmup) {
      measured.push(window);
    }
  }
  if (config.method === "percentile") {
    return percentile(
      measured.map((window) => window.averageBitsPerSecond),
      config.percentile,
    );
  }
  return estimateSteadyState(measured);
}
