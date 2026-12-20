import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const targets = Array.from({ length: 32 }, (_, i) => `https://host${i}.test/data`);

async function measure(
  firstBytes: number,
  secondBytes: number,
  idleRttMs: number,
  workers?: number,
  afterProbe = 0,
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
        if (afterProbe && starts.length <= 16)
          setTimeout(() => send(afterProbe), firstStart + 1400 - performance.now());
        const arrival = firstStart + (idleRttMs === 600 ? 3700 : 3100);
        setTimeout(() => send(1000), arrival - performance.now());
        setTimeout(() => send(1000), arrival + 200 - performance.now());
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
      sampling: { intervalMs: 500, warmupMs: 3000, capMs: 8000 },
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
  [125_000, 124_999, 0, undefined, 8, 8],
  [125_000, 125_000, 0, undefined, 8, 16],
  [2_000_000, 265_625, 200, undefined, 8, 8],
  [125_000, 265_625, 600, undefined, 8, 8],
  [250_000, 1_000_000, 200, undefined, 8, 16],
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
    expect(result.download?.bitsPerSecond).toBe(final * 1000 * 8 * 5);
  },
);

it("uses the sustained gain after a doubling, excluding the new workers' first RTT", async () => {
  for (const [bytes, final] of [
    [275_000, 16],
    [275_001, 32],
  ] as const) {
    const result = await measure(2_000_000, 500_000, 20, undefined, bytes);
    const steps = [{ atMs: 1000, count: 16 }];
    if (final === 32) steps.push({ atMs: 2000, count: 32 });
    expect(result.diagnostics.connections.download).toEqual({ start: 8, final, steps });
    expect(result.download?.bitsPerSecond).toBe(final * 1000 * 8 * 5);
  }
});
