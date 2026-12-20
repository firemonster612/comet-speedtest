import { expect, it } from "vitest";

import { normalizeConfig } from "../../config";
import { MeasurementRun } from "../measurementRun";
import { percentile } from "../percentile";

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
