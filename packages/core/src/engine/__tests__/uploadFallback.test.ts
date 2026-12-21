import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Chrome fails every streaming upload on an HTTP/1.1 hop (a TLS-inspecting
// proxy, or HTTPS without HTTP/2). The XHR retry must still run when upload
// receipts are configured, as NetPulse always does.
it("retries a failed streaming upload over XHR with upload receipts configured", async () => {
  vi.useFakeTimers();
  let polls = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (new URL(url).pathname !== "/receipts")
      return new Response(null, { status: 204 });
    polls += 1;
    const serverMs = 50_000 + polls * 250;
    return Response.json({ bytes: polls * 50_000, serverMs, nowMs: serverMs });
  });
  let uploadStarts = 0;
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-upload") return;
        const { workerId } = command.job;
        const emit = (data: WorkerEvent, at: number) =>
          setTimeout(() => this.onmessage?.({ data } as MessageEvent<WorkerEvent>), at);
        if (++uploadStarts <= 2) {
          emit(
            {
              type: "error",
              workerId,
              error: { message: "net::ERR_H2_OR_QUIC_REQUIRED" },
            },
            5,
          );
          return;
        }
        for (let at = 1; at < 8000; at += 500) {
          emit({ type: "bytes", phase: "upload", workerId, bytes: 50_000, at }, at);
        }
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest(
    {
      targets: {
        latency: "https://probe.test/idle",
        download: ["https://a.test/d"],
        upload: ["https://a.test/u", "https://b.test/u"],
        uploadReceipts: "https://probe.test/receipts",
      },
      test: {
        selection: { phases: ["upload"], loadedLatency: false },
        upload: { workers: 2, transport: "fetch-stream" },
        latency: { idleRequests: 1, reachabilityCheck: false },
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
  const outcome = await run;
  expect(outcome.ok).toBe(true);
  expect(outcome.ok && outcome.result.diagnostics).toMatchObject({
    actualTransports: { upload: "xhr-chunked" },
    fallbackReasons: [expect.stringContaining("fell back to xhr-chunked")],
  });
});
