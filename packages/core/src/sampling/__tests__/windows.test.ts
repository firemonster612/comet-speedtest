import { normalizeConfig } from "@comet-speedtest/config";
import { describe, expect, it } from "vitest";

import type { SpeedSample } from "../../results/resultTypes";
import { MeasurementRun } from "../measurementRun";
import { percentile } from "../percentile";
import { buildWindows, finalBitsPerSecond } from "../windows";

function samplingFor(overrides: Record<string, number | string>) {
  return normalizeConfig({
    targets: { download: "/d", upload: "/u" },
    test: { sampling: overrides },
  }).test.sampling;
}

function sample(bytes: number, durationMs: number): SpeedSample {
  return {
    phase: "download",
    startedAtMs: 0,
    endedAtMs: durationMs,
    durationMs,
    bytes,
    bitsPerSecond: (bytes * 8 * 1000) / durationMs,
    warmup: false,
    workerBreakdown: [{ workerId: "w", bytes }],
  };
}

describe("sampling math and windowing", () => {
  it("calculates interpolated percentiles", () => {
    expect(percentile([10, 20, 30, 40, 50], 75)).toBe(40);
    expect(percentile([10, 20], 50)).toBe(15);
  });

  it("weights window throughput by sample duration", () => {
    const sampling = samplingFor({ samplesPerWindow: 2, warmupWindowCount: 0 });
    // A late timer: the same 1.25 MB over 100 ms and over 1,000 ms.
    const [window] = buildWindows(
      "download",
      [sample(1_250_000, 100), sample(1_250_000, 1_000)],
      sampling,
    );

    // 2.5 MB in 1.1 s is 18.18 Mbps, not the 55 Mbps mean of the two rates.
    expect(window?.averageBitsPerSecond).toBeCloseTo(18_181_818.18, 1);
  });

  it("groups samples, marks warmup, and calculates final p75", () => {
    const sampling = samplingFor({
      method: "percentile",
      intervalMs: 500,
      samplesPerWindow: 6,
      measuredWindowCount: 5,
      warmupWindowCount: 1,
      percentile: 75,
    });
    const samples: SpeedSample[] = Array.from({ length: 36 }, (_, index) => ({
      phase: "download",
      startedAtMs: index * 500,
      endedAtMs: (index + 1) * 500,
      durationMs: 500,
      bytes: 125_000 * (index + 1),
      bitsPerSecond: 2_000_000 * (index + 1),
      warmup: index < 6,
      workerBreakdown: [{ workerId: "w", bytes: 125_000 }],
    }));

    const windows = buildWindows("download", samples, sampling);

    expect(windows).toHaveLength(6);
    expect(windows[0]?.warmup).toBe(true);
    expect(finalBitsPerSecond(windows, sampling)).toBe(55_000_000);
  });

  it("samples, windows, and finalizes deterministically with an injected clock", () => {
    const sampling = samplingFor({
      method: "percentile",
      intervalMs: 500,
      samplesPerWindow: 2,
      measuredWindowCount: 2,
      warmupWindowCount: 1,
      percentile: 75,
    });
    let clockMs = 0;
    const run = new MeasurementRun("download", sampling, true, () => clockMs);

    for (const factor of [1, 2, 3, 4, 5, 6]) {
      clockMs += 500;
      run.record({ workerId: "w", bytes: 125_000 * factor, at: clockMs });
      const recorded = run.sample();
      expect(recorded.durationMs).toBe(500);
      expect(recorded.bitsPerSecond).toBe(2_000_000 * factor);
    }

    const { throughput, windows, samples } = run.finish();
    expect(samples).toHaveLength(6);
    expect(windows).toHaveLength(3);
    expect(windows[0]?.warmup).toBe(true);
    expect(throughput.samples).toHaveLength(6);
    // Window averages 3M (warmup), 7M, 11M -> p75 over the two measured windows.
    expect(throughput.bitsPerSecond).toBe(10_000_000);
  });

  it("does not drop samples recorded beyond the expected total", () => {
    const sampling = samplingFor({
      intervalMs: 500,
      samplesPerWindow: 2,
      measuredWindowCount: 1,
      warmupWindowCount: 0,
    });
    let clockMs = 0;
    const run = new MeasurementRun("upload", sampling, true, () => clockMs);

    for (let index = 0; index < run.totalSamples + 1; index += 1) {
      clockMs += 500;
      run.record({ workerId: "w", bytes: 100_000, at: clockMs });
      run.sample();
    }

    expect(run.finish().samples).toHaveLength(run.totalSamples + 1);
  });
});
