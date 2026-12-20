import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function upload({
  errors = [],
  failure = 404,
  maxBytes,
  delayMs = 0,
  progressMs = 1,
  sinkMs = 0,
  idleRttMs = 0,
}: {
  errors?: number[];
  failure?: number | "network" | "timeout" | "invalid";
  maxBytes?: number;
  delayMs?: number;
  progressMs?: number;
  sinkMs?: number;
  idleRttMs?: number;
}) {
  vi.useFakeTimers();
  const ids = new Set<string | null>();
  let polls = 0;
  const pollTimes: number[] = [];
  let pending = 0;
  let peak = 0;
  vi.stubGlobal("fetch", async (url: string, { signal }: RequestInit) => {
    if (new URL(url).pathname === "/idle") {
      await new Promise((resolve) => setTimeout(resolve, idleRttMs));
      return new Response(null, { status: 204 });
    }
    pollTimes.push(performance.now() - idleRttMs);
    ids.add(new URL(url).searchParams.get("cometTest"));
    polls++;
    pending++;
    peak = Math.max(peak, pending);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    pending--;
    if (performance.now() - idleRttMs < sinkMs)
      return new Response(null, { status: 404 });
    if (errors.includes(polls)) {
      if (failure === "network") throw new TypeError("fetch failed");
      if (failure === "timeout") {
        return new Promise((_, reject) => {
          signal!.addEventListener("abort", () => reject(signal!.reason), {
            once: true,
          });
        });
      }
      if (failure === "invalid") return Response.json({ bytes: -1 });
      return new Response(null, { status: failure });
    }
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
        for (let at = progressMs; at < 8000; at += 500) {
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
        latency: "https://probe.test/idle",
        download: "/d",
        upload: ["https://a.test/u", "https://b.test/u"],
        uploadReceipts: "https://probe.test/receipts",
      },
      test: {
        selection: {
          phases: idleRttMs ? ["idle-latency", "upload"] : ["upload"],
          loadedLatency: false,
        },
        upload: { workers: 2, transport: "xhr-chunked", maxBytes: maxBytes ?? null },
        latency: { idleRequests: 1, reachabilityCheck: false },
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
  expect(times).toEqual([...times].sort((a, b) => a - b));
  return { polls, pollTimes, ...result };
}

it("uses the server clock across ports and resets the error streak on success", async () => {
  expect(await upload({ errors: [3, 4, 6, 7] })).toMatchObject({
    ok: true,
    result: {
      upload: { bitsPerSecond: 10000 },
      diagnostics: {
        stopReason: { download: null, upload: "stable" },
        variability: { download: null, upload: { cv: 0, variable: false } },
        uploadCounting: "server",
        uploadCountingFallback: null,
      },
    },
  });
});

it("switches the whole measurement to worker counts after three consecutive 404s", async () => {
  expect(await upload({ errors: [14, 15, 16] })).toMatchObject({
    ok: true,
    polls: 16,
    result: {
      upload: { bitsPerSecond: 16000, bytesTransferred: 10000 },
      diagnostics: {
        uploadCounting: "client",
        uploadCountingFallback: { reason: "http-error", status: 404, atMs: 4001 },
        stopReason: { upload: "stable" },
      },
    },
  });
});

it("keeps at most one slow poll in flight", async () => {
  expect(await upload({ delayMs: 350 })).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server", uploadCountingFallback: null } },
  });
});

it("waits for worker progress and tolerates startup 404s until the sink reads its first byte", async () => {
  const run = await upload({ progressMs: 900, sinkMs: 1900 });
  expect(run.pollTimes[0]).toBe(1150);
  expect(run).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server", uploadReceiptsStartMs: 1900 } },
  });
});

it("falls back after 3000 ms without a first receipt", async () => {
  expect(await upload({ progressMs: 900, sinkMs: 5000 })).toMatchObject({
    pollTimes: [1150, 1400, 1650, 1900, 2150, 2400, 2650, 2900, 3150, 3400, 3650],
    ok: true,
    result: {
      diagnostics: {
        uploadCounting: "client",
        uploadReceiptsStartMs: null,
        uploadCountingFallback: { reason: "no-first-receipt", atMs: 3900 },
      },
    },
  });
});

it("allows eight idle RTTs for the first receipt on long paths", async () => {
  expect(await upload({ sinkMs: 4700, idleRttMs: 600 })).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server", uploadReceiptsStartMs: 4751 } },
  });
});

it("keeps server counting when each receipt takes two seconds on a satellite link", async () => {
  expect(await upload({ delayMs: 2000, idleRttMs: 600 })).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        uploadCounting: "server",
        uploadReceiptsStartMs: 2251,
        uploadCountingFallback: null,
      },
    },
  });
});

it("reports a dead endpoint at the first receipt deadline", async () => {
  expect(
    await upload({ errors: [1, 2], failure: "timeout", idleRttMs: 600 }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        uploadCounting: "client",
        uploadCountingFallback: { reason: "no-first-receipt", atMs: 4801 },
      },
    },
  });
});

it("allows six idle round trips for each poll after the first success", async () => {
  expect(
    await upload({ errors: [2, 3, 4], failure: "timeout", idleRttMs: 400 }),
  ).toMatchObject({
    ok: true,
    polls: 4,
    result: {
      diagnostics: {
        uploadCounting: "client",
        uploadCountingFallback: { reason: "timeout", atMs: 7701 },
      },
    },
  });
});

it.each([
  [429, { reason: "http-429", status: 429, atMs: 1001 }],
  ["network", { reason: "network", atMs: 1001 }],
  ["invalid", { reason: "invalid-receipt", atMs: 1001 }],
  ["timeout", { reason: "timeout", atMs: 6501 }],
] as const)(
  "reports the third consecutive %s failure after a receipt",
  async (failure, fallback) => {
    const outcome = await upload({ errors: [2, 3, 4], failure });
    expect(outcome).toMatchObject({
      ok: true,
      polls: 4,
      result: {
        diagnostics: { uploadCounting: "client", uploadCountingFallback: fallback },
      },
    });
  },
);

it("explains a byte cap before the first receipt pair", async () => {
  expect(await upload({ maxBytes: 1500 })).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        uploadCounting: "client",
        uploadCountingFallback: { reason: "insufficient-receipts", atMs: 501 },
      },
    },
  });
});
