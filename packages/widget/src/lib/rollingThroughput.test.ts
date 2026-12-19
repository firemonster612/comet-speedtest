import type { SpeedSample } from "@comet-speedtest/core";
import { describe, expect, it } from "vitest";

import { liveBitsPerSecond } from "./rollingThroughput";

describe("liveBitsPerSecond", () => {
  it("climbs and then levels off instead of following dips in noisy samples", () => {
    // 250 ms samples: ramp up, then noisy around 100 Mbps.
    const mbps = [10, 40, 70, 90, 110, 80, 105, 95, 60, 100, 98, 102];
    const readings = mbps.map((_, i) =>
      liveBitsPerSecond(
        mbps.slice(0, i + 1).map((value) => sample("download", value)),
        "download",
      ),
    ) as number[];

    // Never goes down during the phase.
    for (let i = 1; i < readings.length; i += 1) {
      expect(readings[i]).toBeGreaterThanOrEqual(readings[i - 1] as number);
    }
    // Averages the trailing 1.5 s, so a single 110 Mbps spike doesn't set the
    // reading, and the plateau sits near the steady rate.
    expect(readings.at(-1)! / 1e6).toBeGreaterThan(85);
    expect(readings.at(-1)! / 1e6).toBeLessThan(100);
  });

  it("only uses the phase's own samples", () => {
    const samples = [
      sample("download", 50),
      sample("upload", 900),
      sample("download", 50),
    ];
    expect(liveBitsPerSecond(samples, "download")).toBe(50_000_000);
    expect(liveBitsPerSecond(samples, "upload")).toBe(900_000_000);
  });

  it("returns null when the phase has no samples", () => {
    expect(liveBitsPerSecond([sample("download", 10)], "upload")).toBe(null);
  });
});

/** A 250 ms sample at `mbps`. */
function sample(phase: SpeedSample["phase"], mbps: number): SpeedSample {
  const durationMs = 250;
  const bytes = (mbps * 1_000_000 * durationMs) / 8000;
  return {
    phase,
    startedAtMs: 0,
    endedAtMs: durationMs,
    durationMs,
    bytes,
    bitsPerSecond: (bytes * 8000) / durationMs,
    warmup: false,
    workerBreakdown: [],
  };
}
