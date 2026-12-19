import type { SpeedSample } from "@comet-speedtest/core";
import { describe, expect, it } from "vitest";

import { liveBitsPerSecond } from "./rollingThroughput";

describe("liveBitsPerSecond", () => {
  it("averages the trailing 1.5 s, so one noisy sample barely moves it", () => {
    // 250 ms samples: steady around 100 Mbps with one 160 Mbps spike last.
    const mbps = [100, 98, 102, 100, 99, 101, 160];
    const reading = liveBitsPerSecond(
      mbps.map((value) => sample("download", value)),
      "download",
    ) as number;
    // The last six samples (1.5 s) average to 110 Mbps, not 160.
    expect(reading / 1e6).toBeCloseTo(110, 0);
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
