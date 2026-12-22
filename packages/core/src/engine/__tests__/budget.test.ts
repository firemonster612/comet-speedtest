import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function runWithProbes(
  probes: (number | null)[],
  {
    downloadCap,
    receipts,
    streamFailureMs,
    dispatchMs = 0,
    transferMs = 0,
  }: {
    downloadCap?: number | undefined;
    receipts?: boolean;
    streamFailureMs?: number;
    dispatchMs?: number;
    transferMs?: number;
  },
) {
  vi.useFakeTimers();
  let polls = 0;
  vi.stubGlobal("fetch", async (url: string, { signal }: RequestInit) => {
    if (new URL(url).pathname === "/receipts") {
      const serverMs = ++polls * 250;
      return Response.json({ bytes: polls ** 2 * 100_000, serverMs, nowMs: serverMs });
    }
    const delay = probes.shift();
    if (delay === null) {
      return new Promise((_, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      });
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      private timer: ReturnType<typeof setTimeout> | undefined;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download" && command.type !== "start-upload")
          return;
        const phase = command.type === "start-download" ? "download" : "upload";
        const { workerId } = command.job;
        const emit = (data: WorkerEvent) =>
          this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
        const dispatch = () => emit({ type: "ready", workerId });
        // Uneven bins, so no phase stops early as stable.
        let sent = 0;
        const transfer = () => {
          const bytes = ++sent % 2 ? 1000 : 3000;
          emit({ type: "bytes", phase, workerId, bytes, at: performance.now() });
          this.timer = setTimeout(transfer, 500);
        };
        if (dispatchMs) setTimeout(dispatch, dispatchMs);
        else dispatch();
        if (transferMs) setTimeout(transfer, dispatchMs + transferMs);
        else transfer();
        if (phase === "upload" && streamFailureMs !== undefined) {
          setTimeout(
            () =>
              emit({
                type: "error",
                workerId,
                error: { message: "stream interrupted" },
              }),
            streamFailureMs,
          );
        }
      }
      terminate() {
        clearTimeout(this.timer);
      }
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
        latency: { reachabilityCheck: false, timeoutMs: 7000 },
        download: { maxDurationMs: downloadCap ?? null },
        upload: {
          transport: streamFailureMs === undefined ? "xhr-chunked" : "fetch-stream",
        },
      },
    },
    {
      capabilities: {
        xhrUpload: true,
        workers: true,
        fetchRequestStreaming: true,
        fetchResponseStreaming: true,
        abortController: true,
      },
    },
  );
  const run = engine.run();
  await vi.runAllTimersAsync();
  return run;
}

async function measure(rtt: number, downloadCap?: number, receipts = false) {
  const outcome = await runWithProbes([rtt + 10, rtt, rtt - 10, rtt, rtt], {
    downloadCap,
    receipts,
  });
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

it("runs a still-rising upload past its budget until the extended test length", async () => {
  const rising = await measure(50, undefined, true);
  expect(rising.diagnostics).toMatchObject({
    uploadCounting: "server",
    stopReason: { upload: "cap" },
  });
  expect(rising.diagnostics.variability.upload?.varied).toBe(true);
  expect(Date.parse(rising.completedAt) - Date.parse(rising.startedAt)).toBe(27450);
  const bins = rising.upload!.samples!.filter((bin) => !bin.warmup);
  expect(bins[0]!.startedAtMs).toBe(6650 + 2750);
  expect(bins.at(-1)!.endedAtMs).toBe(6650 + 20750);
  const ordinary = await measure(150, undefined, true);
  expect(ordinary.diagnostics.stopReason.upload).toBe("cap");
  expect(ordinary.upload!.samples!.filter((bin) => !bin.warmup)[0]!.startedAtMs).toBe(
    8750 + 2750,
  );
});

it("allows each phase to receive data after two idle probes time out", async () => {
  const outcome = await runWithProbes([null, null, 40, 40, 40], {
    dispatchMs: 750,
    transferMs: 2900,
  });
  expect(outcome).toMatchObject({
    ok: true,
    result: {
      latency: { idle: { medianMs: 40 } },
      diagnostics: { stopReason: { download: "budget", upload: "budget" } },
      download: { bytesTransferred: 4000 },
      // After a slow download, the upload keeps to the four-worker minimum.
      upload: { bytesTransferred: 4000 },
    },
  });
});

it("preserves the stream failure when no time remains for an upload retry", async () => {
  // 200 ms of probes and 6,425 ms of download leave 7,425 ms for upload.
  const outcome = await runWithProbes([40, 40, 40, 40, 40], { streamFailureMs: 7400 });
  expect(outcome).toMatchObject({
    ok: false,
    error: {
      code: "upload-failed",
      message: expect.stringContaining("stream interrupted"),
    },
  });
});
