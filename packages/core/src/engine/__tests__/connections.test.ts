import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const targets = Array.from({ length: 10 }, (_, i) => `https://host${i}.test/data`);

async function measure(
  firstBytes: number,
  secondBytes: number,
  idleRttMs: number,
  workers?: number,
) {
  vi.useFakeTimers();
  const starts: string[] = [];
  vi.stubGlobal("fetch", async () => {
    await new Promise((resolve) => setTimeout(resolve, idleRttMs));
    return new Response(null, { status: 204 });
  });
  let firstStart: number | undefined;
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download") return;
        const { workerId, target } = command.job;
        starts.push(target);
        const send = (bytes: number) =>
          this.onmessage?.({
            data: {
              type: "bytes",
              phase: "download",
              workerId,
              at: performance.now(),
              bytes,
            },
          } as MessageEvent<WorkerEvent>);
        firstStart ??= performance.now();
        send(firstBytes);
        if (starts.length <= 8) setTimeout(() => send(secondBytes), 750);
        setTimeout(() => send(1000), firstStart + 2100 - performance.now());
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest({
    targets: { download: targets, upload: "/unused" },
    test: {
      selection: { phases: ["idle-latency", "download"], loadedLatency: false },
      latency: { idleRequests: 1 },
      download: workers === undefined ? {} : { workers },
      sampling: { intervalMs: 500, warmupMs: 2000, capMs: 2500 },
    },
  });
  const run = engine.run();
  await vi.runAllTimersAsync();
  const result = await run;
  expect(result.ok).toBe(true);
  if (!result.ok) throw result.error;
  expect(starts).toEqual(targets.slice(0, starts.length));
  return result.result;
}

it.each([
  [125_000, 265_624, 0, undefined, 8, 8],
  [125_000, 265_625, 0, undefined, 8, 10],
  [200_000, 210_000, 0, undefined, 8, 8],
  [125_000, 265_625, 200, undefined, 8, 8],
  [125_000, 265_625, 600, undefined, 8, 8],
  [250_000, 1_000_000, 200, undefined, 8, 10],
  [125_000, 265_625, 200, 9, 9, 9],
] as const)(
  "sizes the pool from %i then %i bytes at %i ms RTT with override %s",
  async (first, second, rtt, workers, start, final) => {
    const result = await measure(first, second, rtt, workers);
    expect(result.diagnostics.connections.download).toEqual({
      start,
      final,
      steps: start === final ? [] : [{ atMs: 1000, count: final }],
    });
    expect(result.diagnostics.origins.download.used).toBe(final);
    expect(result.download?.bitsPerSecond).toBe(final * 1000 * 8 * 2);
  },
);
