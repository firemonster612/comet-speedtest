import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function upload(errors: number[], delayMs = 0) {
  vi.useFakeTimers();
  const ids = new Set<string | null>();
  let polls = 0;
  let pending = 0;
  let peak = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    ids.add(new URL(url).searchParams.get("cometTest"));
    polls++;
    pending++;
    peak = Math.max(peak, pending);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    pending--;
    if (errors.includes(polls)) return new Response(null, { status: 404 });
    const serverMs = 50_000 + polls * 240;
    return Response.json({ bytes: polls * 300, serverMs, nowMs: serverMs + 1 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-upload") return;
        const { workerId, target } = command.job;
        ids.add(new URL(target).searchParams.get("cometTest"));
        for (let at = 1; at < 8000; at += 500) {
          setTimeout(
            () =>
              this.onmessage?.({
                data: { type: "bytes", phase: "upload", workerId, bytes: 500, at },
              } as MessageEvent<WorkerEvent>),
            at,
          );
        }
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest(
    {
      targets: {
        download: "/d",
        upload: ["https://a.test/u", "https://b.test/u"],
        uploadReceipts: "https://probe.test/receipts",
      },
      test: {
        selection: { phases: ["upload"], loadedLatency: false },
        upload: { workers: 2, transport: "xhr-chunked" },
        latency: { reachabilityCheck: false },
      },
      result: { includeRawSamples: true },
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
  const times: number[] = [];
  engine.on("sample", ({ sample }) => times.push(sample.endedAtMs));
  const run = engine.run();
  await vi.runAllTimersAsync();
  const result = await run;
  expect(peak).toBe(1);
  expect(ids.size).toBe(1);
  expect([...ids][0]).toMatch(/^[\w-]{21}[AQgw]$/);
  expect(times).toEqual(times.toSorted((a, b) => a - b));
  return { polls, ...result };
}

it("uses the server clock across ports and resets the error streak on success", async () => {
  expect(await upload([3, 4, 6, 7])).toMatchObject({
    ok: true,
    result: {
      upload: { bitsPerSecond: 10000 },
      diagnostics: {
        stopReason: { download: null, upload: "stable" },
        uploadCounting: "server",
      },
    },
  });
});

it("switches the whole measurement to worker counts after three consecutive 404s", async () => {
  expect(await upload([14, 15, 16])).toMatchObject({
    ok: true,
    polls: 16,
    result: {
      upload: { bitsPerSecond: 16000, bytesTransferred: 9000 },
      diagnostics: { uploadCounting: "client", stopReason: { upload: "stable" } },
    },
  });
});

it("keeps at most one slow poll in flight", async () => {
  expect(await upload([], 350)).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server" } },
  });
});
