import type { RuntimeConfig } from "@comet-speedtest/config";
import { describe, expect, it } from "vitest";

import { aggregateLatency } from "../diagnostics";
import { createSpeedTest } from "../index";
import type {
  CapabilityReport,
  RunOutcome,
  SpeedTestResult,
} from "../results/resultTypes";
import {
  createTestSpeedTest,
  type DeterministicPhaseAdapter,
  PartialThroughputPhaseError,
  SyntheticMeasurementAdapter,
} from "../testing";

const FULL_CAPS: CapabilityReport = {
  fetchResponseStreaming: true,
  fetchRequestStreaming: true,
  xhrUpload: true,
  workers: true,
  abortController: true,
};

const FAST_SAMPLING = {
  intervalMs: 500,
  samplesPerWindow: 1,
  measuredWindowCount: 1,
  warmupWindowCount: 0,
};

function makeEngine(
  configOverrides: Partial<RuntimeConfig> = {},
  options: {
    capabilities?: Partial<CapabilityReport>;
    adapter?: DeterministicPhaseAdapter;
  } = {},
) {
  return createTestSpeedTest(
    {
      targets: { download: "/d", upload: "/u", latency: "/l" },
      result: { includeRawSamples: true },
      ...configOverrides,
      test: {
        latency: { enabled: false },
        sampling: FAST_SAMPLING,
        ...configOverrides.test,
      },
    },
    {
      capabilities: { ...FULL_CAPS, ...options.capabilities },
      measurementAdapter: options.adapter ?? new SyntheticMeasurementAdapter(),
    },
  );
}

function expectComplete(outcome: RunOutcome): SpeedTestResult {
  if (!outcome.ok) {
    throw new Error(`expected a complete run, got ${outcome.error.code}`);
  }
  return outcome.result;
}

describe("@comet-speedtest/core engine integration", () => {
  it("keeps deterministic adapters off the root options interface", () => {
    const assertRootOptionsRejectAdapters = () => {
      createSpeedTest(
        { targets: { download: "/d", upload: "/u" } },
        {
          // @ts-expect-error Adapter injection belongs to the explicit testing seam.
          measurementAdapter: new SyntheticMeasurementAdapter(),
        },
      );
    };

    expect(assertRootOptionsRejectAdapters).toBeTypeOf("function");
  });

  it("emits phase events and returns a complete synthetic result", async () => {
    const engine = makeEngine(
      {
        test: {
          latency: { enabled: false },
          sampling: {
            intervalMs: 500,
            samplesPerWindow: 2,
            measuredWindowCount: 2,
            warmupWindowCount: 1,
          },
        },
      },
      { capabilities: { fetchRequestStreaming: false } },
    );
    const events: string[] = [];
    engine.on("phase-start", (event) => events.push(event.phase));
    engine.on("result", () => events.push("result"));

    const result = expectComplete(await engine.run());

    expect(events).toEqual([
      "idle-latency",
      "download",
      "upload",
      "finalize",
      "result",
    ]);
    expect(result.download?.samples).toHaveLength(6);
    expect(result.upload?.windows).toHaveLength(3);
    expect(result.diagnostics.actualTransports.upload).toBe("xhr-chunked");
    expect(result.diagnostics.measurementBasis.upload).toBe(
      "xhr upload progress events",
    );
    expect(result.bufferbloat.grade).toBeNull();
  });

  it("honors configured and per-call phase selection and rejects invalid selections", async () => {
    const downloadOnly = makeEngine(
      { test: { selection: { phases: ["download"], loadedLatency: false } } },
      { capabilities: { fetchRequestStreaming: false, xhrUpload: false } },
    );
    const dlResult = expectComplete(await downloadOnly.run());
    expect(dlResult.download?.samples).toHaveLength(1);
    expect(dlResult.upload).toBeNull();
    expect(dlResult.diagnostics.workersRequested).toEqual({ download: 4, upload: 0 });

    const uploadOnly = makeEngine(
      { test: { latency: { enabled: true, idleRequests: 0 } } },
      { capabilities: { fetchResponseStreaming: false, xhrUpload: false } },
    );
    const ulResult = expectComplete(
      await uploadOnly.run({
        selection: { phases: ["upload"], loadedLatency: false },
      }),
    );
    expect(ulResult.download).toBeNull();
    expect(ulResult.upload?.samples).toHaveLength(1);
    expect(ulResult.diagnostics.actualTransports).toEqual({
      download: null,
      upload: "fetch-stream",
    });

    const invalid = await makeEngine().run({ selection: { phases: [] } });
    expect(invalid).toMatchObject({
      ok: false,
      error: {
        code: "config-invalid",
        message: expect.stringContaining("test.selection.phases"),
      },
      partial: null,
    });
  });

  it("reports transport-unsupported and phase-specific upload errors", async () => {
    const unsupported = makeEngine(
      { test: { upload: { transport: "fetch-stream", allowFallback: false } } },
      { capabilities: { fetchRequestStreaming: false } },
    );
    expect(await unsupported.run()).toMatchObject({
      ok: false,
      error: { code: "transport-unsupported" },
    });

    const failingUpload = makeEngine(
      {},
      {
        adapter: {
          runIdleLatency: (opts) =>
            new SyntheticMeasurementAdapter().runIdleLatency(opts),
          async runPhase(opts) {
            if (opts.phase === "upload") {
              throw new Error("upload endpoint rejected the body");
            }
            return new SyntheticMeasurementAdapter().runPhase(opts);
          },
        },
      },
    );
    expect(await failingUpload.run()).toMatchObject({
      ok: false,
      error: { code: "upload-failed", phase: "upload" },
    });
  });

  it("preserves completed and in-flight phase results on stopped partial runs", async () => {
    const blockingUpload: DeterministicPhaseAdapter = {
      runIdleLatency: (opts) => new SyntheticMeasurementAdapter().runIdleLatency(opts),
      async runPhase(opts) {
        if (opts.phase === "download") {
          return new SyntheticMeasurementAdapter().runPhase(opts);
        }
        await new Promise((_resolve, reject) => {
          if (opts.signal.aborted) {
            reject(new Error("Run aborted"));
            return;
          }
          opts.signal.addEventListener(
            "abort",
            () => reject(new Error("Run aborted")),
            {
              once: true,
            },
          );
        });
        throw new Error("unreachable");
      },
    };
    const stoppedEngine = makeEngine({}, { adapter: blockingUpload });
    stoppedEngine.on("phase-start", (event) => {
      if (event.phase === "upload") {
        stoppedEngine.stop();
      }
    });
    expect(await stoppedEngine.run()).toMatchObject({
      ok: false,
      error: { code: "aborted", phase: "upload" },
      partial: {
        completedPhases: {
          download: expect.objectContaining({
            bitsPerSecond: expect.any(Number) as number,
          }),
        },
      },
    });

    const partialUpload = {
      throughput: {
        bitsPerSecond: 12_000_000,
        bytesTransferred: 1_500_000,
        durationMs: 1000,
        percentile: 75,
        sampleIntervalMs: 500,
        samplesPerWindow: 1,
        measuredWindowCount: 1,
        warmupWindowCount: 0,
        windows: [],
        samples: [
          {
            phase: "upload" as const,
            startedAtMs: 0,
            endedAtMs: 500,
            durationMs: 500,
            bytes: 750_000,
            bitsPerSecond: 12_000_000,
            warmup: false,
            workerBreakdown: [{ workerId: "upload-0", bytes: 750_000 }],
          },
        ],
      },
      loadedLatency: aggregateLatency([]),
      workersStarted: 1,
      workerErrors: [],
    };
    const partialEngine = makeEngine(
      {},
      {
        adapter: {
          runIdleLatency: (opts) =>
            new SyntheticMeasurementAdapter().runIdleLatency(opts),
          async runPhase(opts) {
            if (opts.phase === "upload") {
              throw new PartialThroughputPhaseError("Run aborted", partialUpload);
            }
            return new SyntheticMeasurementAdapter().runPhase(opts);
          },
        },
      },
    );
    partialEngine.on("phase-start", (event) => {
      if (event.phase === "upload") {
        partialEngine.stop();
      }
    });
    expect(await partialEngine.run()).toMatchObject({
      ok: false,
      error: { code: "aborted", phase: "upload" },
      partial: {
        diagnostics: { workersStarted: { upload: 1 } },
        completedPhases: {
          upload: expect.objectContaining({
            bitsPerSecond: 12_000_000,
            samples: expect.arrayContaining([
              expect.objectContaining({ bytes: 750_000 }),
            ]) as unknown[],
          }),
        },
      },
    });
  });

  it("streams cloned state snapshots through subscribe() and honors run({ signal })", async () => {
    const engine = makeEngine({
      test: { latency: { enabled: true, idleRequests: 2 }, sampling: FAST_SAMPLING },
    });
    const seen: Array<{ type: string; status: string }> = [];
    const unsubscribe = engine.subscribe((state, event) => {
      seen.push({ type: event.type, status: state.status });
      state.status = "error";
    });

    const preAborted = await engine.run({ signal: AbortSignal.abort("before start") });
    expect(preAborted).toMatchObject({ ok: false, error: { code: "aborted" } });
    expect(seen.map((item) => item.type)).toEqual(["start", "error"]);
    expect(seen.at(-1)?.status).toBe("aborted");
    expect(engine.getState().status).toBe("aborted");

    // Pre-aborted runs report aborted even when workers are unavailable.
    const noWorkers = makeEngine({}, { capabilities: { workers: false } });
    expect(await noWorkers.run({ signal: AbortSignal.abort("cancel") })).toMatchObject({
      ok: false,
      error: { code: "aborted" },
    });
    expect(noWorkers.getState().status).toBe("aborted");

    // Non-cloneable abort reasons (e.g. Error with a function cause) must not throw.
    expect(
      await engine.run({
        signal: AbortSignal.abort(new Error("cancel", { cause: () => {} })),
      }),
    ).toMatchObject({ ok: false, error: { code: "aborted" } });

    const midRun = new AbortController();
    const unsubMid = engine.subscribe((_state, event) => {
      if (event.type === "phase-start" && event.phase === "download") {
        midRun.abort("stop during download");
      }
    });
    expect(await engine.run({ signal: midRun.signal })).toMatchObject({
      ok: false,
      error: { code: "aborted", phase: "download" },
    });
    unsubMid();

    unsubscribe();
    seen.length = 0;
    expect(
      (
        await engine.run({
          selection: { phases: ["idle-latency"], loadedLatency: false },
        })
      ).ok,
    ).toBe(true);
    expect(seen).toEqual([]);
  });

  it("defers late subscribers and isolates snapshots across synchronous restarts", async () => {
    const engine = makeEngine({
      test: { latency: { enabled: true, idleRequests: 1 }, sampling: FAST_SAMPLING },
    });
    const lateEvents: string[] = [];
    const handles: {
      unsubLate: (() => void) | null;
      restartedRun: ReturnType<typeof engine.run> | null;
    } = { unsubLate: null, restartedRun: null };
    const unsubStart = engine.on("start", () => {
      if (!handles.unsubLate) {
        handles.unsubLate = engine.subscribe((_s, event) =>
          lateEvents.push(event.type),
        );
      }
    });
    const resultSnapshots: Array<{ runId: string | null; status: string }> = [];
    const unsubResultSub = engine.subscribe((state, event) => {
      if (event.type === "result") {
        resultSnapshots.push({ runId: state.runId, status: state.status });
      }
    });
    const unsubRestart = engine.on("result", () => {
      if (!handles.restartedRun) {
        handles.restartedRun = engine.run({
          selection: { phases: ["idle-latency"], loadedLatency: false },
        });
      }
    });

    const run1 = expectComplete(
      await engine.run({
        selection: { phases: ["idle-latency"], loadedLatency: false },
      }),
    );
    const run2 = expectComplete((await handles.restartedRun)!);
    unsubStart();
    unsubRestart();
    unsubResultSub();
    handles.unsubLate?.();

    expect(lateEvents[0]).not.toBe("start");
    expect(resultSnapshots).toEqual([
      { runId: run1.runId, status: "complete" },
      { runId: run2.runId, status: "complete" },
    ]);
  });
});
