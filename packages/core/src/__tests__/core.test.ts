import { describe, expect, it, vi } from "vitest";

import { normalizeConfig, type RuntimeConfig, RuntimeConfigError } from "../config";
import { aggregateLatency } from "../diagnostics";
import { probeOrigins } from "../engine/phaseTargets";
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

const FAST_SAMPLING = { warmupMs: 0, capMs: 500 };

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

  it("normalizes a parsed config whose diagnostics field is null", () => {
    const parsed = JSON.parse(
      '{"targets":{"download":"/d","upload":"/u"},"diagnostics":null}',
    ) as RuntimeConfig;

    const engine = createSpeedTest(parsed, { baseUrl: "https://speed.example.test/" });

    expect(engine.getConfig().targets.download).toEqual([
      "https://speed.example.test/d",
    ]);
  });

  it("re-normalizes an edited copy of a normalized config instead of trusting its hash", () => {
    const baseUrl = "https://speed.example.test/";
    const original = normalizeConfig(
      { targets: { download: "/one", upload: "/u" } },
      { baseUrl },
    );
    const edited = { ...original, targets: { ...original.targets, download: "/two" } };

    const engine = createSpeedTest(edited, { baseUrl });

    expect(engine.getConfig().targets.download).toEqual([
      "https://speed.example.test/two",
    ]);
    expect(engine.getConfig().diagnostics.configHash).not.toBe(
      original.diagnostics.configHash,
    );
  });

  it("rejects a parsed null config with a RuntimeConfigError", () => {
    const parsed = JSON.parse("null") as RuntimeConfig;

    expect(() => createSpeedTest(parsed)).toThrow(RuntimeConfigError);
  });

  it("emits phase events and returns a complete synthetic result", async () => {
    const engine = makeEngine(
      {
        test: {
          latency: { enabled: false },
          sampling: { intervalMs: 500, warmupMs: 500, capMs: 1500 },
        },
      },
      { capabilities: { fetchRequestStreaming: false } },
    );
    const events: string[] = [];
    const completedDownloadBits: (number | undefined)[] = [];
    engine.on("phase-start", (event) => events.push(event.phase));
    engine.on("phase-complete", (event) => {
      if (event.phase === "download") {
        completedDownloadBits.push(event.result?.bitsPerSecond);
      }
    });
    engine.on("result", () => events.push("result"));

    const result = expectComplete(await engine.run());

    expect(events).toEqual([
      "idle-latency",
      "download",
      "upload",
      "finalize",
      "result",
    ]);
    expect(completedDownloadBits).toEqual([result.download?.bitsPerSecond]);
    expect(result.download?.samples).toHaveLength(3);
    expect(result.upload?.windows).toHaveLength(3);
    expect(result.diagnostics.actualTransports.upload).toBe("xhr-chunked");
    expect(result.diagnostics.measurementBasis.upload).toBe(
      "xhr upload progress events",
    );
    expect(result.bufferbloat.grade).toBeNull();
  });

  it("runs download-only selection from config without requiring upload transports", async () => {
    const engine = makeEngine(
      { test: { selection: { phases: ["download"], loadedLatency: false } } },
      { capabilities: { fetchRequestStreaming: false, xhrUpload: false } },
    );
    const phases: string[] = [];
    engine.on("phase-start", (event) => phases.push(event.phase));

    const result = expectComplete(await engine.run());

    expect(phases).toEqual(["download", "finalize"]);
    expect(result.download?.samples).toHaveLength(1);
    expect(result.upload).toBeNull();
    expect(result.latency).toEqual({
      idle: null,
      underDownloadLoad: null,
      underUploadLoad: null,
    });
    expect(result.diagnostics.testSelection).toEqual({
      phases: ["download"],
      loadedLatency: { download: false, upload: false },
    });
    expect(result.diagnostics.workersRequested).toEqual({ download: 4, upload: 0 });
  });

  it("honors per-call upload-only selection without requiring download streaming", async () => {
    const engine = makeEngine(
      { test: { latency: { enabled: true, idleRequests: 0 } } },
      { capabilities: { fetchResponseStreaming: false, xhrUpload: false } },
    );
    const phases: string[] = [];
    engine.on("phase-start", (event) => phases.push(event.phase));

    const result = expectComplete(
      await engine.run({
        selection: { phases: ["upload"], loadedLatency: false },
      }),
    );

    expect(phases).toEqual(["upload", "finalize"]);
    expect(result.download).toBeNull();
    expect(result.upload?.samples).toHaveLength(1);
    expect(result.latency).toEqual({
      idle: null,
      underDownloadLoad: null,
      underUploadLoad: null,
    });
    expect(result.diagnostics.testSelection).toEqual({
      phases: ["upload"],
      loadedLatency: { download: false, upload: false },
    });
    expect(result.diagnostics.actualTransports).toEqual({
      download: null,
      upload: "fetch-stream",
    });
  });

  it("rejects invalid per-call phase selections", async () => {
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

  it.each<[string, NonNullable<RuntimeConfig["test"]>, string[]]>([
    [
      "download-only without download loaded latency",
      {
        selection: {
          phases: ["download"],
          loadedLatency: { download: false, upload: true },
        },
      },
      ["https://speed.example.test/download"],
    ],
    [
      "selected phases with latency disabled",
      {
        latency: { enabled: false },
        selection: {
          phases: ["idle-latency", "download"],
          loadedLatency: true,
        },
      },
      ["https://speed.example.test/download"],
    ],
    [
      "idle-latency-only with latency disabled",
      {
        latency: { enabled: false },
        selection: { phases: ["idle-latency"], loadedLatency: false },
      },
      [],
    ],
    [
      "idle-latency-only with idleRequests set to 0",
      {
        latency: { enabled: true, idleRequests: 0 },
        selection: { phases: ["idle-latency"], loadedLatency: false },
      },
      [],
    ],
    [
      "enabled idle-latency",
      {
        latency: { enabled: true, idleRequests: 2 },
        selection: { phases: ["idle-latency"], loadedLatency: false },
      },
      ["https://speed.example.test/latency"],
    ],
    [
      "download with enabled loaded latency",
      {
        latency: { enabled: true },
        selection: {
          phases: ["download"],
          loadedLatency: { download: true, upload: false },
        },
      },
      ["https://speed.example.test/download"],
    ],
  ])("probes only required targets for %s", async (_label, testOverrides, expected) => {
    const probed: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      probed.push(String(input));
      return new Response(null, { status: 204 });
    });
    try {
      const config = normalizeConfig({
        targets: {
          download: "https://speed.example.test/download",
          upload: "https://speed.example.test/upload",
          latency: "https://speed.example.test/latency",
        },
        test: testOverrides,
      });
      await probeOrigins(config, config.test.selection, new AbortController().signal);
      expect(probed).toEqual(expected.map((url) => expect.stringContaining(url)));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports transport-unsupported when upload fallback is disabled", async () => {
    const unsupported = makeEngine(
      { test: { upload: { transport: "fetch-stream", allowFallback: false } } },
      { capabilities: { fetchRequestStreaming: false } },
    );
    expect(await unsupported.run()).toMatchObject({
      ok: false,
      error: { code: "transport-unsupported" },
    });
  });

  it("sizes upload sockets by the bandwidth-delay product after a multi-gigabit download", async () => {
    const downloadAt = (bitsPerSecond: number): DeterministicPhaseAdapter => ({
      runIdleLatency: (opts) => new SyntheticMeasurementAdapter().runIdleLatency(opts),
      async runPhase(opts) {
        const result = await new SyntheticMeasurementAdapter().runPhase(opts);
        if (opts.phase === "download") result.throughput.bitsPerSecond = bitsPerSecond;
        return result;
      },
    });
    // Synthetic idle RTT is 13 ms; one HTTP/1.1 origin allows six sockets.
    const run = async (bitsPerSecond: number) =>
      expectComplete(
        await makeEngine(
          {
            targets: { download: "/d", upload: "/u", latency: "http://probe.test/l" },
            test: { latency: { enabled: true, idleRequests: 3 } },
          },
          { adapter: downloadAt(bitsPerSecond) },
        ).run(),
      ).diagnostics.workersRequested.upload;

    expect(await run(1.9e9)).toBe(6);
    expect(await run(2e9)).toBe(4);
    expect(await run(6e9)).toBe(5);
  });

  it("probes no latency beside workers that hold every socket of its origin", async () => {
    const loaded = async (workers: number) =>
      expectComplete(
        await makeEngine({
          targets: { download: "http://s.test/d", upload: "http://s.test/u" },
          test: { latency: { enabled: true, idleRequests: 1 }, download: { workers } },
        }).run(),
      ).latency.underDownloadLoad;

    // A starved probe would only time the browser's queue.
    expect(await loaded(6)).toBeNull();
    expect(await loaded(4)).not.toBeNull();
  });

  it("reports phase-specific upload failures", async () => {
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

  it("preserves completed phase results when stopped during a later phase", async () => {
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
  });

  it("preserves in-flight partial phase results on abort", async () => {
    const partialUpload = {
      throughput: {
        bitsPerSecond: 12_000_000,
        bytesTransferred: 1_500_000,
        durationMs: 1000,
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

  it("streams cloned state snapshots through subscribe() and stops on unsubscribe", async () => {
    const engine = makeEngine({
      test: { latency: { enabled: true, idleRequests: 2 }, sampling: FAST_SAMPLING },
    });
    const seen: Array<{ type: string; status: string }> = [];
    const unsubscribe = engine.subscribe((state, event) => {
      seen.push({ type: event.type, status: state.status });
      // @ts-expect-error A JS subscriber can still mutate its own readonly snapshot.
      state.status = "error";
    });

    const preAborted = await engine.run({ signal: AbortSignal.abort("before start") });
    expect(preAborted).toMatchObject({ ok: false, error: { code: "aborted" } });
    expect(seen.map((item) => item.type)).toEqual(["start", "error"]);
    expect(seen.at(-1)?.status).toBe("aborted");
    expect(engine.getState().status).toBe("aborted");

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

  it("honors pre-aborted, non-cloneable, and mid-run AbortSignals", async () => {
    const noWorkers = makeEngine({}, { capabilities: { workers: false } });
    expect(await noWorkers.run({ signal: AbortSignal.abort("cancel") })).toMatchObject({
      ok: false,
      error: { code: "aborted" },
    });
    expect(noWorkers.getState().status).toBe("aborted");

    const engine = makeEngine({
      test: { latency: { enabled: true, idleRequests: 2 }, sampling: FAST_SAMPLING },
    });
    // Attach a subscriber so state snapshot cloning exercises non-cloneable abort reasons.
    const abortSnapshots: string[] = [];
    const unsubAbort = engine.subscribe((state) => {
      abortSnapshots.push(state.status);
    });
    expect(
      await engine.run({
        signal: AbortSignal.abort(new Error("cancel", { cause: () => {} })),
      }),
    ).toMatchObject({ ok: false, error: { code: "aborted" } });
    unsubAbort();
    expect(abortSnapshots.at(-1)).toBe("aborted");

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

    expect(lateEvents[0]).toBe("phase-start");
    expect(resultSnapshots).toEqual([
      { runId: run1.runId, status: "complete" },
      { runId: run2.runId, status: "complete" },
    ]);
  });
});
