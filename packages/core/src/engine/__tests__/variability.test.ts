import { expect, it } from "vitest";

import { normalizeConfig } from "../../config";
import { aggregateLatency } from "../../latency/latencyProbe";
import { MeasurementRun } from "../../sampling/measurementRun";
import { detectCapabilities } from "../../transport/capabilities";
import { lineEvidence } from "../loadedLatency";
import type { WorkerPhaseOptions } from "../phases";
import { buildSuccessResult, createRunDiagnostics } from "../runHelpers";

const config = normalizeConfig({
  targets: { download: "/d", upload: "/u" },
  test: { sampling: { warmupMs: 500 } },
});

function measure(
  rates: number[],
  idleMs: number | null = 20,
  declined = false,
  uploadChanging = false,
) {
  function phase(direction: "download" | "upload") {
    const run = new MeasurementRun(direction, config.test.sampling, false, () => 0);
    for (const [index, mbps] of [1, ...rates].entries()) {
      const at = (index + 1) * 500;
      run.record({ workerId: "w", bytes: mbps * 62_500, at });
      run.sample(at);
    }
    return {
      throughput: run.finish().throughput,
      loadedLatency: null,
      workersStarted: 1,
      workerErrors: [],
      declined,
      changing: direction === "upload" && uploadChanging,
    };
  }
  return buildSuccessResult({
    runId: "test",
    startedAt: new Date().toISOString(),
    configHash: "test",
    idle:
      idleMs === null
        ? null
        : aggregateLatency([
            {
              phase: "idle",
              startedAtMs: 0,
              endedAtMs: idleMs,
              latencyMs: idleMs,
              ok: true,
            },
          ]),
    download: phase("download"),
    upload: phase("upload"),
    diagnostics: createRunDiagnostics({
      config,
      selection: config.test.selection,
      selectedThroughputPhases: ["download", "upload"],
      capabilities: detectCapabilities(),
    }),
  }).diagnostics.variability;
}

it("reports interpolated p10 and p90 in bits per second without warmup", () => {
  expect(measure([80, 114, 95, 130, 50, 110, 90, 140]).download).toMatchObject({
    low: 71e6,
    high: 133e6,
    varied: true,
  });
});

it("keeps steady and short measurements quiet", () => {
  for (const rates of [[95, 96, 95, 96], [10, 100], [10]]) {
    const { download, upload } = measure(rates);
    expect(download?.varied).toBe(false);
    expect(upload?.varied).toBe(false);
  }
});

it("requires a measured idle RTT below 100 ms for a 40% upload spread", () => {
  const rates = [75, 100, 125];
  for (const idle of [200, 100, null]) {
    expect(measure(rates, idle).upload).toMatchObject({
      variable: true,
      varied: false,
    });
  }
  expect(measure(rates, 99).upload?.varied).toBe(true);
});

it("lets an upload show a changing line only below 100 ms", () => {
  const shows = (idleRttMs: number) =>
    lineEvidence(
      { phase: "upload", idleRttMs, extendDeadline: 28_000 } as WorkerPhaseOptions,
      null,
    ).shows;
  expect([99, 100].map(shows)).toEqual([true, false]);
});

it("includes the 15% threshold in both directions", () => {
  expect(measure([90, 100, 108.75])).toMatchObject({
    download: { varied: true },
    upload: { varied: true },
  });
  expect(measure([90, 100, 108.7])).toMatchObject({
    download: { varied: false },
    upload: { varied: false },
  });
});

it("stores no range without measured bins", () => {
  expect(measure([]).download).toMatchObject({ low: null, high: null, varied: false });
});

it("flags a download that fell and couldn't run on, though its bins hold still", () => {
  expect(measure([100, 100, 100, 100], 20, true).download?.varied).toBe(true);
  expect(measure([100, 100, 100, 100], 20, false).download?.varied).toBe(false);
});

it("flags a steady download when the upload after it saw the line change", () => {
  expect(measure([100, 100, 100, 100], 150, false, true).download?.varied).toBe(true);
});
