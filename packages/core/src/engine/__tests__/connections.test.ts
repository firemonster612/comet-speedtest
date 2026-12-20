import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const targets = Array.from({ length: 10 }, (_, i) => `https://host${i}.test/data`);

async function measure(firstBytes: number, workers?: number) {
  vi.useFakeTimers();
  const starts: string[] = [];
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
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
        send(firstBytes);
        setTimeout(() => send(1000), 2100 - performance.now());
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest({
    targets: { download: targets, upload: "/unused" },
    test: {
      selection: { phases: ["download"], loadedLatency: false },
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
  [390_624, undefined, 8, 8],
  [390_625, undefined, 8, 10],
  [390_625, 9, 9, 9],
] as const)(
  "uses the first second of traffic to size the pool, %i bytes per worker, override %s",
  async (bytes, workers, start, final) => {
    const result = await measure(bytes, workers);
    expect(result.diagnostics.connections.download).toEqual({
      start,
      final,
      steps: start === final ? [] : [{ atMs: 1000, count: final }],
    });
    expect(result.diagnostics.origins.download.used).toBe(final);
    expect(result.download?.bitsPerSecond).toBe(final * 1000 * 8 * 2);
  },
);
