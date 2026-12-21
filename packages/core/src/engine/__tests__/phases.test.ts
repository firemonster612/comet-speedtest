import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeConfig } from "../../config";
import type { SpeedTestDiagnostics } from "../../results/resultTypes";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";
import { runWorkerPhase } from "../phases";

/** Stub `Worker` so every started throughput worker runs `script`. */
function stubWorkers(script: (emit: (event: WorkerEvent) => void) => void): void {
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;

      postMessage(command: WorkerCommand): void {
        if (command.type === "stop") {
          return;
        }
        queueMicrotask(() => {
          script((event) =>
            this.onmessage?.({ data: event } as MessageEvent<WorkerEvent>),
          );
        });
      }

      terminate(): void {}
    },
  );
}

const transferring = (emit: (event: WorkerEvent) => void): void => {
  emit({ type: "ready", workerId: "download-0" });
  emit({ type: "bytes", workerId: "download-0", phase: "download", bytes: 1e6, at: 0 });
};

function runDownload(options: {
  maxDurationMs: number | null;
  warmupMs: number;
  signal?: AbortSignal;
  idleRttMs?: number;
  capMs?: number;
  dataLimit?: SpeedTestDiagnostics["dataLimit"]["download"];
}) {
  const config = normalizeConfig({
    targets: { download: "https://x.test/d", upload: "https://x.test/u" },
    test: {
      download: { workers: 1, maxDurationMs: options.maxDurationMs },
      sampling: {
        intervalMs: options.capMs ? 500 : 100,
        capMs: options.capMs ?? 100,
        minMeasuredMs: options.capMs ?? 100,
        warmupMs: options.warmupMs,
      },
    },
  });
  return runWorkerPhase({
    phase: "download",
    config,
    runId: "run-1",
    workerTargets: config.targets.download,
    idleRttMs: options.idleRttMs ?? 0,
    latencyTarget: config.targets.latency,
    progress: {
      startedAt: performance.now(),
      workers: { selected: 0, measured: 0, late: 0 },
      origins: { advertised: 1, reachable: 1, used: 0 },
      dataLimit: options.dataLimit ?? { maxBytes: null, reached: false },
      bytesReported: 0,
    },
    uploadTransport: "fetch-stream",
    loadedLatency: false,
    signal: options.signal ?? new AbortController().signal,
    emit: { sample: () => {}, window: () => {}, latency: () => {} },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("runWorkerPhase", () => {
  it("reports available bytes when a time cap cuts warmup short", async () => {
    stubWorkers(transferring);
    const dataLimit = { maxBytes: null, reached: false };
    const result = await runDownload({ maxDurationMs: 1, warmupMs: 1000, dataLimit });
    expect(result.stopReason).toBe("cap");
    expect(result.throughput.bitsPerSecond).toBeGreaterThan(0);
    expect(dataLimit).toMatchObject({ reached: false, measuredFromWarmup: true });
  });

  it.each([
    { firstByteMs: 3500, idleRttMs: 200, durationMs: 8500, measuredWindowCount: 11 },
    {
      firstByteMs: 1200,
      idleRttMs: 600,
      durationMs: 10800,
      measuredWindowCount: 6,
      maxDurationMs: 12000,
    },
    {
      firstByteMs: 10000,
      idleRttMs: 600,
      durationMs: 2000,
      measuredWindowCount: 0,
      maxDurationMs: 12000,
    },
    // From 400 ms the limit is thirty round trips: 18 s at 600 ms.
    { firstByteMs: 11000, idleRttMs: 600, durationMs: 7000, measuredWindowCount: 3 },
  ])(
    "counts from payload at $firstByteMs ms, bounded by the phase limit from phase start",
    async ({
      firstByteMs,
      idleRttMs,
      durationMs,
      measuredWindowCount,
      maxDurationMs = null,
    }) => {
      vi.useFakeTimers();
      stubWorkers((emit) => {
        const workerId = "download-0";
        emit({ type: "ready", workerId });
        for (let at = firstByteMs; at < firstByteMs + durationMs; at += 100) {
          setTimeout(
            () =>
              emit({ type: "bytes", phase: "download", bytes: 125000, workerId, at }),
            at,
          );
        }
      });
      const dataLimit = { maxBytes: null, reached: false };
      const run = runDownload({
        maxDurationMs,
        warmupMs: 3000,
        capMs: 8000,
        idleRttMs,
        dataLimit,
      });
      const result = expect(run).resolves.toMatchObject({
        stopReason: "cap",
        throughput: { durationMs, measuredWindowCount },
      });
      await vi.runAllTimersAsync();
      await result;
      expect((await run).throughput.bitsPerSecond).toBeGreaterThan(0);
      if (!measuredWindowCount)
        expect(dataLimit).toMatchObject({ measuredFromWarmup: true });
    },
  );

  it("fails when every worker failed, even if maxDurationMs ended the phase", async () => {
    stubWorkers((emit) => {
      transferring(emit);
      emit({
        type: "error",
        workerId: "download-0",
        error: { message: "Download failed with HTTP 500" },
      });
    });

    await expect(runDownload({ maxDurationMs: 1, warmupMs: 0 })).rejects.toThrow(
      "HTTP 500",
    );
  });

  it("leaves no abort listeners on the run signal after the phase", async () => {
    stubWorkers(transferring);
    const signal = new AbortController().signal;
    const listeners = new Set<unknown>();
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (type: string, listener: unknown, options?: unknown) => {
      listeners.add(listener);
      add(type, listener as EventListener, options as AddEventListenerOptions);
    };
    signal.removeEventListener = (type: string, listener: unknown) => {
      listeners.delete(listener);
      remove(type, listener as EventListener);
    };

    const result = await runDownload({
      maxDurationMs: null,
      warmupMs: 0,
      signal,
    });

    expect(result.throughput.bitsPerSecond).toBeGreaterThan(0);
    expect(listeners.size).toBe(0);
  });
});

it("lets one of 32 slow-starting uploads carry a 10 Mbit/s phase", async () => {
  vi.useFakeTimers();
  try {
    let count = 0;
    stubWorkers((emit) => {
      const index = count++;
      const workerId = "upload-" + index;
      setTimeout(() => emit({ type: "ready", workerId }), 900 + index * 30);
      if (index !== 0) return;
      for (let at = 3650; at < 11650; at += 500) {
        setTimeout(
          () => emit({ type: "bytes", phase: "upload", workerId, bytes: 625000, at }),
          at,
        );
      }
    });
    const targets = Array.from(
      { length: 32 },
      (_, i) => `https://test.local:${8000 + i}/upload`,
    );
    const config = normalizeConfig({
      targets: { download: "/d", upload: targets },
      test: { upload: { workers: 32 } },
    });
    const result = expect(
      runWorkerPhase({
        phase: "upload",
        config,
        runId: "run-1",
        workerTargets: targets,
        idleRttMs: 20,
        latencyTarget: config.targets.latency,
        progress: {
          startedAt: performance.now(),
          workers: { selected: 0, measured: 0, late: 0 },
          origins: { advertised: 32, reachable: 32, used: 0 },
          dataLimit: { maxBytes: null, reached: false },
          bytesReported: 0,
        },
        uploadTransport: "xhr-chunked",
        loadedLatency: false,
        signal: new AbortController().signal,
        emit: { sample: () => {}, window: () => {}, latency: () => {} },
      }),
    ).resolves.toMatchObject({
      workersStarted: 32,
      throughput: { bitsPerSecond: 10000000 },
    });
    await vi.runAllTimersAsync();
    await result;
  } finally {
    vi.useRealTimers();
  }
});
