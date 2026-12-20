import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function measure(
  delays: number[],
  warmupMs: number,
  capMs: number,
  phase: "download" | "upload" = "download",
) {
  vi.useFakeTimers();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download" && command.type !== "start-upload")
          return;
        const { workerId } = command.job;
        const delay = delays[Number(workerId.split("-")[1])]!;
        const emit = (data: WorkerEvent) =>
          this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
        emit({ type: "ready", workerId });
        for (let t = delay; t < capMs; t += 50) {
          setTimeout(
            () =>
              emit({
                type: "bytes",
                workerId,
                phase,
                bytes: 125_000,
                at: performance.now(),
              }),
            t,
          );
        }
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest({
    targets: {
      download: delays.map((_, i) => `https://host${i}.test/data`),
      upload: delays.map((_, i) => `https://host${i}.test/upload`),
    },
    test: {
      selection: { phases: [phase], loadedLatency: false },
      latency: { reachabilityCheck: false },
      sampling: { intervalMs: 100, warmupMs, capMs },
    },
  });
  const result = engine.run();
  await vi.runAllTimersAsync();
  const outcome = await result;
  if (!outcome.ok) throw outcome.error;
  return outcome.result;
}

it("waits for eight upload streams when seven take 1.5 seconds", async () => {
  const result = await measure([0, ...Array(7).fill(1500)], 100, 3000, "upload");
  expect(result.diagnostics.workers.upload).toEqual({
    selected: 8,
    measured: 8,
    late: 0,
  });
  expect(result.upload!.windows!.find((w) => !w.warmup)!.startedAtMs).toBe(1500);
  expect(result.upload!.bitsPerSecond).toBe(160_000_000);
  expect(result.diagnostics.errors).toEqual([]);
});

it("finishes with five workers and reports three that never delivered", async () => {
  const result = await measure(
    [0, 0, 0, 0, 350, Infinity, Infinity, Infinity],
    100,
    2000,
  );
  expect(result.diagnostics.workers.download).toEqual({
    selected: 8,
    measured: 5,
    late: 0,
  });
  expect(result.download!.windows!.find((w) => !w.warmup)!.startedAtMs).toBe(1000);
  expect(result.download!.bitsPerSecond).toBe(100_000_000);
  expect(result.download!.durationMs).toBeLessThanOrEqual(2000);
  expect(result.diagnostics.errors.map((e) => e.message)).toEqual(
    [5, 6, 7].map((i) => expect.stringContaining(`download-${i}`)),
  );
});

it("keeps a slow upload alive after the deadline and freezes the measured count", async () => {
  const result = await measure([0, 0, 0, 0, 0, 0, 0, 2650], 100, 3500, "upload");
  expect(result.diagnostics.workers.upload).toEqual({
    selected: 8,
    measured: 7,
    late: 1,
  });
  expect(result.upload!.windows!.find((w) => !w.warmup)!.startedAtMs).toBe(2500);
  expect(result.upload!.bitsPerSecond).toBeGreaterThan(140_000_000);
  expect(result.diagnostics.errors).toEqual([]);
});

it("counts a late arrival during ordinary warmup as measured", async () => {
  const result = await measure([0, 0, 0, 0, 0, 0, 0, 1150], 1500, 2500);
  expect(result.diagnostics.workers.download).toEqual({
    selected: 8,
    measured: 8,
    late: 1,
  });
  expect(result.download!.bitsPerSecond).toBe(160_000_000);
});
it("restarts warmup on expansion without counting late arrivals as measured traffic", async () => {
  const result = await measure([...Array(8).fill(0), 450], 1500, 4000, "upload");
  expect(result.diagnostics.connections.upload.final).toBe(9);
  expect(result.diagnostics.workers.upload.measured).toBe(9);
  const measured = result.upload!.windows!.filter((w) => !w.warmup);
  expect(measured[0]!.startedAtMs).toBe(2500);
  expect(result.upload!.bitsPerSecond).toBe(180_000_000);
});

it("keeps eight workers if a new warmup leaves no full measurement bin", async () => {
  const result = await measure(Array(9).fill(0), 1500, 2500, "upload");
  expect(result.diagnostics.workers.upload).toEqual({
    selected: 8,
    measured: 8,
    late: 0,
  });
  expect(result.upload!.windows!.find((w) => !w.warmup)!.startedAtMs).toBe(1500);
});
