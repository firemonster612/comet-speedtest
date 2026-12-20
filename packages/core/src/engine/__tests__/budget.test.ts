import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function measure(rtt: number, downloadCap?: number, receipts = false) {
  vi.useFakeTimers();
  const probes = [rtt + 10, rtt, rtt - 10, rtt, rtt];
  let polls = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (new URL(url).pathname === "/receipts") {
      const serverMs = ++polls * 250;
      return Response.json({ bytes: polls ** 2 * 100, serverMs, nowMs: serverMs });
    }
    await new Promise((resolve) => setTimeout(resolve, probes.shift()));
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download" && command.type !== "start-upload")
          return;
        const phase = command.type === "start-download" ? "download" : "upload";
        const data: WorkerEvent = {
          type: "bytes",
          phase,
          workerId: command.job.workerId,
          bytes: 1000,
          at: performance.now(),
        };
        this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest(
    {
      targets: {
        download: "/d",
        upload: "/u",
        latency: "/ping",
        ...(receipts ? { uploadReceipts: "/receipts" } : {}),
      },
      result: { includeRawSamples: true },
      test: {
        selection: { loadedLatency: false },
        latency: { reachabilityCheck: false },
        download: { maxDurationMs: downloadCap ?? null },
        upload: { transport: "xhr-chunked" },
      },
    },
    {
      capabilities: {
        xhrUpload: true,
        workers: true,
        fetchRequestStreaming: false,
        fetchResponseStreaming: true,
        abortController: true,
      },
    },
  );
  const run = engine.run();
  await vi.runAllTimersAsync();
  const outcome = await run;
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw outcome.error;
  expect(outcome.result.latency.idle?.samples).toHaveLength(5);
  return outcome.result;
}

it.each([
  [45, 14050, 6412, "budget"],
  [50, 14050, 6400, "budget"],
  [55, 14800, 6762, "budget"],
  [80, 16400, 8000, "cap"],
  [150, 16750, 8000, "cap"],
] as const)(
  "shares one clock across five probes and both phases at %i ms RTT",
  async (rtt, elapsed, download, reason) => {
    const result = await measure(rtt);
    expect(Date.parse(result.completedAt) - Date.parse(result.startedAt)).toBe(elapsed);
    expect(result.download?.durationMs).toBe(download);
    expect(result.diagnostics.stopReason).toEqual({ download: reason, upload: reason });
    expect(result.diagnostics.longPath).toBe(rtt > 50);
  },
);

it("gives unused download time to upload without extending its own cap", async () => {
  const result = await measure(50, 5000);
  expect(result.upload?.durationMs).toBe(8000);
  expect(result.diagnostics.stopReason).toEqual({ download: "cap", upload: "cap" });
});

it("uses the full server interval after two seconds only when the budget cuts upload", async () => {
  const clipped = await measure(50, undefined, true);
  expect(clipped.diagnostics).toMatchObject({
    uploadCounting: "server",
    stopReason: { upload: "budget" },
  });
  expect(clipped.diagnostics.variability.upload?.variable).toBe(true);
  const bins = clipped.upload!.samples!.filter((bin) => !bin.warmup);
  expect(bins[0]!.startedAtMs).toBe(6650 + 2250);
  expect(bins.at(-1)!.endedAtMs).toBe(6650 + 7250);
  // From receipt 9 to 29. The increasing rate makes a trailing estimate differ.
  expect(clipped.upload!.bitsPerSecond).toBe(((29 ** 2 - 9 ** 2) * 100 * 8000) / 5000);
  const ordinary = await measure(150, undefined, true);
  expect(ordinary.diagnostics.stopReason.upload).toBe("cap");
  expect(ordinary.upload!.samples!.filter((bin) => !bin.warmup)[0]!.startedAtMs).toBe(
    8750 + 2750,
  );
});
