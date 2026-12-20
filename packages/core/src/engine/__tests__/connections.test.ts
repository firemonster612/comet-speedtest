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
  phase: "download" | "upload" = "upload",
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
        if (command.type !== "start-download" && command.type !== "start-upload")
          return;
        const { workerId, target } = command.job;
        starts.push(target.split("?")[0]!);
        const send = (bytes: number) =>
          this.onmessage?.({
            data: {
              type: "bytes",
              phase,
              workerId,
              at: performance.now(),
              bytes,
            },
          } as MessageEvent<WorkerEvent>);
        firstStart ??= performance.now();
        send(firstBytes);
        if (starts.length <= 8) setTimeout(() => send(secondBytes), 750);
        const arrival = firstStart + (idleRttMs === 600 ? 5300 : 4100);
        setTimeout(() => send(1000), arrival - performance.now());
        setTimeout(() => send(1000), arrival + 200 - performance.now());
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest({
    targets: { download: targets, upload: targets },
    test: {
      selection: { phases: ["idle-latency", phase], loadedLatency: false },
      latency: { idleRequests: 1 },
      [phase]: workers === undefined ? {} : { workers },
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
  [125_000, 125_000, 0, undefined, 8, 32],
  [2_000_000, 265_625, 200, undefined, 8, 8],
  [250_000, 1_000_000, 200, undefined, 8, 32],
  [125_000, 265_625, 200, 9, 9, 9],
] as const)(
  "sizes the pool from %i then %i bytes at %i ms RTT with override %s",
  async (first, second, rtt, workers, start, final) => {
    const result = await measure(first, second, rtt, workers);
    expect(result.diagnostics.connections.upload).toEqual({
      start,
      final,
      steps: start === final ? [] : [{ atMs: 1000, count: final }],
    });
    expect(result.diagnostics.origins.upload.used).toBe(final);
    expect(result.upload?.bitsPerSecond).toBe(final * 1000 * 8 * 5);
  },
);

it.each([399, 400, 600])(
  "only uploads expand on a quiet %i ms path at 400 ms or above",
  async (rtt) => {
    const result = await measure(1000, 1000, rtt);
    expect(result.diagnostics.connections.upload).toEqual({
      start: 8,
      final: rtt < 400 ? 8 : 32,
      steps: rtt < 400 ? [] : [{ atMs: 2 * rtt, count: 32 }],
    });
  },
);

it.each([0, 200, 600])(
  "caps automatic downloads at eight even on a fast %i ms path",
  async (rtt) => {
    const result = await measure(1_000_000, 2_000_000, rtt, undefined, "download");
    expect(result.diagnostics.connections.download).toEqual({
      start: 8,
      final: 8,
      steps: [],
    });
    expect(result.diagnostics.origins.download).toEqual({
      advertised: 32,
      reachable: 32,
      used: 8,
    });
  },
);

it("respects a fixed download count above eight", async () => {
  const result = await measure(1_000_000, 2_000_000, 0, 16, "download");
  expect(result.diagnostics.connections.download).toEqual({
    start: 16,
    final: 16,
    steps: [],
  });
});
