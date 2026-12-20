import { describe, expect, it } from "vitest";

import { normalizeConfig } from "../../config";
import { MeasurementRun } from "../measurementRun";
import { percentile } from "../percentile";
import { ArrivalRate } from "../windows";

it("calculates interpolated percentiles", () => {
  expect(percentile([10, 20, 30, 40, 50], 75)).toBe(40);
  expect(percentile([10, 20], 50)).toBe(15);
});

it("weights late bins by duration and excludes warmup", () => {
  const { sampling } = normalizeConfig({
    targets: { download: "/d", upload: "/u" },
    test: { sampling: { warmupMs: 500 } },
  }).test;
  const run = new MeasurementRun("download", sampling, true, () => 0);
  for (const at of [500, 600, 1600]) {
    run.record({ workerId: "w", bytes: 1_250_000, at });
    run.sample(at);
  }
  const { throughput, windows } = run.finish();
  expect(windows.map((w) => w.warmup)).toEqual([true, false, false]);
  expect(throughput.bitsPerSecond).toBeCloseTo(18_181_818.18, 1);
});

it("measures 200 ms bursts between arrivals even when a bin contains an extra burst", () => {
  const { sampling } = normalizeConfig({
    targets: { download: "/d", upload: "/u" },
    test: { sampling: { warmupMs: 500, capMs: 2000 } },
  }).test;
  const run = new MeasurementRun("download", sampling, true, () => 0);
  let at = 150;
  for (const end of [500, 1000, 1500, 2000]) {
    while (at < end) {
      run.record({ workerId: "w", bytes: 250000, at });
      at += 200;
    }
    run.sample(end);
  }
  expect(run.finish().throughput.bitsPerSecond).toBe(10000000);
});

describe("ArrivalRate", () => {
  // 1 byte/ms on the wire. A loss holds 200 ms of data back from 900 ms; the
  // resend releases it at 1300 ms, just after the window opens at 1000 ms.
  function heldBack(span: number) {
    const rate = new ArrivalRate(span);
    for (let at = 500; at <= 5000; at += 50) {
      const held = at >= 900 && at < 1300 ? Math.min(at - 900, 200) : 0;
      rate.record(at, at - held, at >= 1000);
    }
    return rate.bitsPerSecond;
  }

  it("counts data released inside the window when ends cannot move", () => {
    expect(heldBack(0)).toBeCloseTo((8000 * (5000 - 900)) / 4000);
  });

  it("moves the start to before the hold and reads the wire rate", () => {
    expect(heldBack(500)).toBe(8000);
  });

  it("keeps a clipped rate's end on the last reading", () => {
    // 1 byte/ms on the wire; the last 200 ms are still held back at the end.
    const rate = new ArrivalRate(500);
    for (let at = 500; at <= 3000; at += 50)
      rate.record(at, Math.min(at, 2800), at >= 1000);
    expect(rate.bitsPerSecond).toBe(8000);
    expect(rate.clippedBitsPerSecond).toBeCloseTo(
      (8000 * (2800 - 1500)) / (3000 - 1500),
    );
  });
});
