import { act, Activity, StrictMode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";

// @vitest-environment jsdom
import { normalizeConfig } from "../../config";
import type { SpeedTestOptions } from "../../index";
import { useSpeedTest } from "../../react";
import type {
  RunOutcome,
  SpeedTestConfig,
  SpeedTestEngine,
} from "../../results/resultTypes";
import {
  createTestSpeedTest,
  type DeterministicPhaseAdapter,
  type IdleLatencyOptions,
  type PhaseOptions,
  SyntheticMeasurementAdapter,
} from "../../testing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface PendingPhase {
  options: PhaseOptions;
  emitSample: () => void;
  emitLatency: () => void;
  succeed: () => Promise<void>;
  fail: (message: string) => void;
  abort: () => void;
}

class ControllableAdapter implements DeterministicPhaseAdapter {
  private readonly synthetic = new SyntheticMeasurementAdapter();
  readonly pending: PendingPhase[] = [];

  runIdleLatency(options: IdleLatencyOptions) {
    return this.synthetic.runIdleLatency(options);
  }

  runPhase(options: PhaseOptions) {
    return new Promise<Awaited<ReturnType<SyntheticMeasurementAdapter["runPhase"]>>>(
      (resolve, reject) => {
        this.pending.push({
          options,
          emitSample: () =>
            options.emit.sample({
              phase: options.phase,
              startedAtMs: 0,
              endedAtMs: 1,
              durationMs: 1,
              bytes: 1,
              bitsPerSecond: 8,
              warmup: false,
              workerBreakdown: [{ workerId: "worker-1", bytes: 1 }],
            }),
          emitLatency: () =>
            options.emit.latency({
              phase: options.phase,
              startedAtMs: 0,
              endedAtMs: 1,
              latencyMs: 1,
              ok: true,
            }),
          succeed: async () => {
            try {
              resolve(await this.synthetic.runPhase(options));
            } catch (error) {
              reject(error);
            }
          },
          fail: (message) => reject(new Error(message)),
          abort: () => {
            expect(options.signal.aborted).toBe(true);
            reject(new Error("Run aborted"));
          },
        });
      },
    );
  }
}

interface TrackedEngine {
  engine: SpeedTestEngine;
  stopSpy: MockInstance<SpeedTestEngine["stop"]>;
  runSpy: MockInstance<SpeedTestEngine["run"]>;
}

const engines: TrackedEngine[] = [];
let adapter = new ControllableAdapter();

function createEngine(config: SpeedTestConfig, options: SpeedTestOptions) {
  const engine = createTestSpeedTest(config, {
    ...options,
    measurementAdapter: adapter,
  });
  const stopSpy = vi.spyOn(engine, "stop");
  const runSpy = vi.spyOn(engine, "run");
  engines.push({ engine, stopSpy, runSpy });
  return engine;
}

describe("useSpeedTest", () => {
  let host: HTMLDivElement;
  let root: Root;
  let controller: ReturnType<typeof useSpeedTest>;

  function Harness({ config, baseUrl }: { config: SpeedTestConfig; baseUrl?: string }) {
    controller = useSpeedTest(config, {
      ...(baseUrl ? { baseUrl } : {}),
      createEngine,
    });
    return null;
  }

  function mount(): void {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }

  // Wrapped so awaiting `startRun` doesn't also await the run itself.
  async function startRun(): Promise<{ run: Promise<RunOutcome | null> }> {
    let run!: Promise<RunOutcome | null>;
    await act(async () => {
      run = controller.start();
    });
    return { run };
  }

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    engines.length = 0;
    adapter = new ControllableAdapter();
  });

  it("stops the engine that owns an active run when config changes and returns null", async () => {
    mount();
    await act(async () => {
      root.render(<Harness config={makeConfig("one")} />);
    });
    const { run } = await startRun();
    await act(async () => {
      root.render(<Harness config={makeConfig("two")} />);
    });

    expect(engines).toHaveLength(2);
    expect(engines[0]?.stopSpy).toHaveBeenCalledOnce();
    expect(engines[1]?.stopSpy).not.toHaveBeenCalled();

    act(() => {
      adapter.pending[0]?.emitSample();
    });
    expect(controller.samples).toHaveLength(0);

    let outcome: RunOutcome | null = null;
    await act(async () => {
      adapter.pending[0]?.abort();
      outcome = await run;
    });
    expect(outcome).toBeNull();
    expect(controller.error).toBeNull();
    expect(controller.result).toBeNull();
  });

  it("forwards baseUrl to the engine and recreates it when baseUrl changes", async () => {
    const config = { targets: { download: "/d", upload: "/u" } };
    mount();
    await act(async () => {
      root.render(<Harness config={config} baseUrl="https://a.example.test/" />);
    });
    expect(controller.config.targets.download).toEqual(["https://a.example.test/d"]);

    await act(async () => {
      root.render(<Harness config={config} baseUrl="https://b.example.test/" />);
    });
    expect(engines).toHaveLength(2);
    expect(controller.config.targets.download).toEqual(["https://b.example.test/d"]);
  });

  it("keys an edited copy of a normalized config by its contents, not its diagnostics", async () => {
    const base = normalizeConfig(
      { targets: { download: "/one", upload: "/u" } },
      { baseUrl: "https://x.example.test/" },
    );
    // A host that edits and re-creates the copy on every render, with fresh
    // diagnostics each time (as re-normalizing would give).
    const edited = (download: string, normalizedAt: string) => ({
      ...base,
      targets: { ...base.targets, download },
      diagnostics: { ...base.diagnostics, normalizedAt },
    });
    mount();
    await act(async () => {
      root.render(<Harness config={edited("https://x.example.test/two", "1")} />);
    });
    await act(async () => {
      root.render(<Harness config={edited("https://x.example.test/two", "2")} />);
    });
    expect(engines).toHaveLength(1);
    expect(controller.config.targets.download).toEqual(["https://x.example.test/two"]);

    // Freezing a copy doesn't make it a normalized config.
    await act(async () => {
      root.render(
        <Harness config={Object.freeze(edited("https://x.example.test/three", "3"))} />,
      );
    });
    expect(engines).toHaveLength(2);
    expect(controller.config.targets.download).toEqual([
      "https://x.example.test/three",
    ]);
  });

  it("returns ok outcomes on completion and failure, and null on concurrent starts", async () => {
    mount();
    await act(async () => {
      root.render(<Harness config={makeConfig("one")} />);
    });
    const { run } = await startRun();

    // Concurrent start while a run is active is a no-op returning null.
    await expect(controller.start()).resolves.toBeNull();

    let completed: RunOutcome | null = null;
    await act(async () => {
      await adapter.pending[0]?.succeed();
      completed = await run;
    });
    expect(completed).toMatchObject({
      ok: true,
      result: { runId: expect.any(String) },
    });
    expect(controller.state.status).toBe("complete");

    const { run: failedRun } = await startRun();
    let failed: RunOutcome | null = null;
    await act(async () => {
      adapter.pending[1]?.fail("download dropped");
      failed = await failedRun;
    });
    expect(failed).toMatchObject({
      ok: false,
      error: { code: "download-failed", phase: "download" },
    });
    expect(controller.error?.code).toBe("download-failed");
  });

  it("reports the engine's run id to onStart, and not for a concurrent start", async () => {
    mount();
    await act(async () => {
      root.render(<Harness config={makeConfig("one")} />);
    });
    const started: string[] = [];
    let run!: Promise<RunOutcome | null>;
    await act(async () => {
      run = controller.start(undefined, (runId) => started.push(runId));
    });
    await expect(
      controller.start(undefined, (runId) => started.push(`second:${runId}`)),
    ).resolves.toBeNull();

    let outcome: RunOutcome | null = null;
    await act(async () => {
      await adapter.pending[0]?.succeed();
      outcome = await run;
    });
    expect(started).toEqual([controller.state.runId]);
    expect(outcome).toMatchObject({ ok: true, result: { runId: started[0] } });
  });

  it("stops the active run on unmount, including under StrictMode", async () => {
    mount();
    await act(async () => {
      root.render(
        <StrictMode>
          <Harness config={makeConfig("one")} />
        </StrictMode>,
      );
    });
    const { run } = await startRun();
    expect(engines[0]?.stopSpy).not.toHaveBeenCalled();

    act(() => root.unmount());

    expect(engines[0]?.stopSpy).toHaveBeenCalledOnce();
    adapter.pending[0]?.abort();
    await expect(run).resolves.toBeNull();
    // afterEach unmounts again; give it a fresh root.
    root = createRoot(host);
  });

  it("leaves running once a run disposed by an effect re-run settles", async () => {
    mount();
    const render = (mode: "visible" | "hidden") =>
      act(async () => {
        root.render(
          <Activity mode={mode}>
            <Harness config={makeConfig("one")} />
          </Activity>,
        );
      });
    await render("visible");
    await startRun();
    // Hiding disposes the run; showing again re-runs the effect on the same engine.
    await render("hidden");
    await render("visible");
    const tracked = engines[0]!;
    expect(engines).toHaveLength(1);
    expect(tracked.stopSpy).toHaveBeenCalledOnce();

    await act(async () => adapter.pending[0]?.abort());
    expect(controller.state.status).toBe("aborted");

    await startRun();
    expect(tracked.runSpy).toHaveBeenCalledTimes(2);
    expect(controller.state.status).toBe("running");
  });

  it("keeps a finished run on screen when the effect re-runs on the same engine", async () => {
    mount();
    const render = (mode: "visible" | "hidden") =>
      act(async () => {
        root.render(
          <Activity mode={mode}>
            <Harness config={makeConfig("one")} />
          </Activity>,
        );
      });
    await render("visible");
    await startRun();
    await act(async () => {
      await adapter.pending[0]?.succeed();
    });
    const finishedRunId = controller.result?.runId;
    expect(finishedRunId).toBeTruthy();

    await render("hidden");
    await render("visible");

    expect(controller.state.status).toBe("complete");
    expect(controller.result?.runId).toBe(finishedRunId);
  });

  function AutoStartHarness({ config }: { config: SpeedTestConfig }) {
    controller = useSpeedTest(config, { createEngine });
    const { start } = controller;
    useEffect(() => {
      void start();
    }, [start]);
    return null;
  }

  async function mountAutoStart(): Promise<TrackedEngine> {
    mount();
    await act(async () => {
      root.render(
        <StrictMode>
          <AutoStartHarness config={makeConfig("one")} />
        </StrictMode>,
      );
    });
    return engines.at(-1)!;
  }

  it("starts from a mount effect under StrictMode once the stopped run settles", async () => {
    const tracked = await mountAutoStart();
    // StrictMode's simulated unmount stopped the first run, which hasn't settled.
    expect(tracked.stopSpy).toHaveBeenCalledOnce();
    expect(tracked.runSpy).toHaveBeenCalledTimes(1);

    await act(async () => adapter.pending[0]?.abort());
    expect(tracked.runSpy).toHaveBeenCalledTimes(2);
    expect(controller.state.status).toBe("running");

    await act(async () => {
      await adapter.pending[1]?.succeed();
    });
    expect(controller.result?.download?.bitsPerSecond).toBeGreaterThan(0);
    expect(controller.state.status).toBe("complete");
  });

  it("stops a run that was waiting for the engine as soon as it starts", async () => {
    const tracked = await mountAutoStart();
    act(() => controller.stop());

    await act(async () => adapter.pending[0]?.abort());

    expect(tracked.runSpy).toHaveBeenCalledTimes(2);
    // Disposal, the user's stop while waiting, then the started run.
    expect(tracked.stopSpy).toHaveBeenCalledTimes(3);
    expect(adapter.pending[1]?.options.signal.aborted).toBe(true);
  });

  it("drops the samples and latency of a phase the engine resets on upload fallback", async () => {
    mount();
    await act(async () => {
      root.render(<Harness config={makeConfig("fallback", ["download", "upload"])} />);
    });
    const { run } = await startRun();

    await act(async () => {
      adapter.pending[0]?.emitLatency();
      await adapter.pending[0]?.succeed();
    });
    await act(async () => {
      adapter.pending[1]?.emitSample();
      adapter.pending[1]?.emitSample();
      adapter.pending[1]?.emitLatency();
    });
    expect(controller.latencySamples.map((sample) => sample.phase)).toEqual([
      "download",
      "upload",
    ]);
    expect(controller.samples.map((sample) => sample.phase)).toEqual([
      "download",
      "upload",
      "upload",
    ]);

    // First upload attempt fails -> real engine emits phase-reset and retries with xhr-chunked.
    await act(async () => adapter.pending[1]?.fail("stream closed"));
    expect(controller.samples.map((sample) => sample.phase)).toEqual(["download"]);
    expect(controller.latencySamples.map((sample) => sample.phase)).toEqual([
      "download",
    ]);

    let outcome: RunOutcome | null = null;
    await act(async () => {
      await adapter.pending[2]?.succeed();
      outcome = await run;
    });
    expect(outcome).toMatchObject({
      ok: true,
      result: { diagnostics: { actualTransports: { upload: "xhr-chunked" } } },
    });
    expect(controller.samples.map((sample) => sample.phase)).toEqual([
      "download",
      "upload",
    ]);
  });
});

function makeConfig(
  id: string,
  phases: Array<"download" | "upload"> = ["download"],
): SpeedTestConfig {
  return normalizeConfig({
    targets: { download: `/download/${id}`, upload: `/upload/${id}` },
    test: {
      latency: { enabled: false, idleRequests: 0 },
      sampling: {
        intervalMs: 500,
        samplesPerWindow: 1,
        measuredWindowCount: 1,
        warmupWindowCount: 0,
      },
      selection: { phases, loadedLatency: false },
    },
  });
}
