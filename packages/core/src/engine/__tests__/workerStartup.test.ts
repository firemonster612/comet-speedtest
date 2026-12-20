import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function measure(delays: number[], warmupMs: number, capMs: number) {
  vi.useFakeTimers();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download") return;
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
                phase: "download",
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
      upload: "/u",
    },
    test: {
      selection: { phases: ["download"], loadedLatency: false },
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

it("drops three stalled requests and measures the other five without ramp-up", async () => {
  const result = await measure(
    [0, 0, 0, 0, 350, Infinity, Infinity, Infinity],
    100,
    1500,
  );
  expect(result.diagnostics.workers.download).toEqual({ selected: 8, measured: 5 });
  const down = result.download!;
  expect(down.windows!.find((w) => !w.warmup)!.startedAtMs).toBeGreaterThanOrEqual(500);
  expect(down.bitsPerSecond).toBe(100_000_000);
  expect(down.durationMs).toBeLessThanOrEqual(1500);
});

it("excludes a late first payload and drops one arriving after its deadline", async () => {
  const result = await measure([0, 0, 0, 0, 350, 400, 450, 550], 100, 1500);
  expect(result.diagnostics.workers.download).toEqual({ selected: 8, measured: 7 });
  expect(result.download!.bitsPerSecond).toBe(140_000_000);
});

it("restarts warmup on expansion without counting late arrivals as measured traffic", async () => {
  const result = await measure([...Array(8).fill(0), 450], 1500, 4000);
  expect(result.diagnostics.connections.download.final).toBe(9);
  expect(result.diagnostics.workers.download.measured).toBe(9);
  const measured = result.download!.windows!.filter((w) => !w.warmup);
  expect(measured[0]!.startedAtMs).toBe(2500);
  expect(result.download!.bitsPerSecond).toBe(180_000_000);
});

it("keeps eight workers if a new warmup leaves no full measurement bin", async () => {
  const result = await measure(Array(9).fill(0), 1500, 2500);
  expect(result.diagnostics.workers.download).toEqual({ selected: 8, measured: 8 });
  expect(result.download!.windows!.find((w) => !w.warmup)!.startedAtMs).toBe(1500);
});
