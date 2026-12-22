import { afterEach, expect, it, vi } from "vitest";

import { normalizeConfig } from "../../config";
import { MeasurementRun } from "../../sampling/measurementRun";
import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";
import { Receipts } from "../receipts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function measure({
  phase = "upload",
  holdAt,
  errors = [],
  failure = 404,
  maxBytes,
  delayMs = 0,
  progressMs = 1,
  sinkMs = 0,
  idleRttMs = 0,
  minRttMs,
  lead = 0,
  idleSamples,
  endpoint = true,
  registered = 2,
  freezeAfter,
  trickle,
  changesAfter = Infinity,
  changesTo = 2,
  transport = "xhr-chunked",
  scale = phase === "upload" ? 100 : 1,
  browserBytes = phase === "download" ? 200_000 : 500,
  answered = 0,
  uncountedAt,
  resent,
  both = false,
  maxDurationMs,
  stopAt,
  loadedMs,
}: {
  phase?: "download" | "upload";
  /** This poll reads 250 bytes short, as if loss recovery held data back. */
  holdAt?: number;
  errors?: number[];
  failure?: number | "network" | "timeout" | "invalid";
  maxBytes?: number;
  delayMs?: number;
  progressMs?: number;
  sinkMs?: number;
  idleRttMs?: number;
  idleSamples?: number[];
  minRttMs?: number;
  lead?: number;
  endpoint?: boolean;
  /** Download requests the server reports registered; each worker makes one. */
  registered?: number;
  /** From this poll on, the server repeats this poll's reading while time moves on. */
  freezeAfter?: number;
  /** What still arrives after that, as a share of the rate before; the clock goes on too. */
  trickle?: number;
  /** After this poll, the server's count grows `changesTo` times as fast: twice, by default. */
  changesAfter?: number;
  changesTo?: number;
  transport?: "xhr-chunked" | "fetch-stream";
  /**
   * Multiplies receipt bytes: 1 is 10 kbit/s, 1000 is 10 Mbit/s. Uploads default to
   * 100: under about 30, an upload's receipts carry under one block.
   */
  scale?: number;
  /** Bytes each worker reports every 500 ms, by the time: downloads default to 6.4 Mbit/s. */
  browserBytes?: number | ((at: number) => number);
  /** Body bytes of an upload request each worker gets answered every 500 ms. */
  answered?: number;
  /** From this poll on, the server can't count the test: another test shares its connection. */
  uncountedAt?: number;
  /**
   * Each reading also reports 1,000 segments sent per poll and this many lost,
   * plus 2 resent needlessly (D-SACK) and a burst of 5,000 resent at the
   * second poll, in warmup.
   */
  resent?: number;
  /** Also run the other direction, at 6.4 Mbit/s in browser counts, without receipts. */
  both?: boolean;
  maxDurationMs?: number;
  /** When the user stops the test. */
  stopAt?: number;
  /** What latency reads under load; unset leaves it unmeasured. */
  loadedMs?: number | ((at: number) => number);
}) {
  vi.useFakeTimers();
  const now = performance.now.bind(performance);
  let fractionalMs = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now() + fractionalMs);
  const ids = new Set<string | null>();
  let polls = 0;
  const pollTimes: number[] = [];
  let pending = 0;
  let puts = 0;
  let peak = 0;
  vi.stubGlobal("fetch", async (url: string, { signal, method }: RequestInit) => {
    // The upload endpoint accepts the PUT check.
    if (method === "PUT") {
      puts++;
      return new Response(null, { status: 204 });
    }
    if (new URL(url).pathname === "/idle") {
      const delay = idleSamples?.shift() ?? idleRttMs;
      await new Promise((resolve) => setTimeout(resolve, Math.floor(delay)));
      fractionalMs += delay % 1;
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
    if (uncountedAt !== undefined && polls >= uncountedAt) {
      return Response.json({ uncounted: "shared-connection" }, { status: 409 });
    }
    const reading = Math.min(polls, freezeAfter ?? Infinity);
    const serverMs = 50_000 + (trickle === undefined ? reading : polls) * 240;
    const units =
      reading +
      (changesTo - 1) * Math.max(0, reading - changesAfter) +
      (trickle ?? 0) * (polls - reading);
    const bytes = (units * 300 - (reading === holdAt ? 250 : 0)) * scale;
    return Response.json({
      bytes: bytes + lead,
      minRttMs,
      serverMs,
      nowMs: 50_000 + polls * 240 + 1,
      requests: registered,
      ...(resent !== undefined && {
        segsOut: reading * 1000,
        segsRetrans:
          reading * (resent + 2) + (performance.now() - idleRttMs >= 500 ? 5000 : 0),
        dsackDups: reading * 2,
      }),
    });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type === "start-loaded-latency") {
          const { workerId } = command.job;
          for (let at = 1; at < 28_000; at += 750) {
            const data = {
              type: "latency",
              phase,
              workerId,
              latencyMs: typeof loadedMs === "function" ? loadedMs(at) : loadedMs,
              at,
              ok: true,
            };
            setTimeout(
              () => this.onmessage?.({ data } as MessageEvent<WorkerEvent>),
              at,
            );
          }
          return;
        }
        if (command.type !== "start-download" && command.type !== "start-upload")
          return;
        const { workerId, target } = command.job;
        if (command.type !== `start-${phase}`) {
          const other = phase === "download" ? "upload" : "download";
          for (let at = 1; at < 28_000; at += 500) {
            const data = { type: "bytes", phase: other, workerId, bytes: 200_000, at };
            setTimeout(
              () => this.onmessage?.({ data } as MessageEvent<WorkerEvent>),
              at,
            );
          }
          return;
        }
        ids.add(new URL(target).searchParams.get("cometTest"));
        const response = {
          data: { type: "response", workerId },
        } as MessageEvent<WorkerEvent>;
        if (phase === "download")
          setTimeout(() => this.onmessage?.(response), progressMs);
        for (let at = progressMs; at < 30_000; at += 500) {
          const bytes =
            typeof browserBytes === "number" ? browserBytes : browserBytes(at);
          setTimeout(
            () =>
              this.onmessage?.({
                data: { type: "bytes", phase, workerId, bytes, at },
              } as MessageEvent<WorkerEvent>),
            at,
          );
          if (answered)
            setTimeout(
              () =>
                this.onmessage?.({
                  data: { type: "uploaded", workerId, bytes: answered },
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
        download: ["https://a.test/d", "https://b.test/d"],
        upload: ["https://a.test/u", "https://b.test/u"],
        [`${phase}Receipts`]: endpoint ? "https://probe.test/receipts" : undefined,
      },
      test: {
        selection: {
          phases: [
            ...(idleRttMs || idleSamples ? (["idle-latency"] as const) : []),
            ...(both ? (["download", "upload"] as const) : [phase]),
          ],
          loadedLatency: loadedMs !== undefined,
        },
        download: {
          workers: 2,
          maxBytes: maxBytes ?? null,
          maxDurationMs: maxDurationMs ?? null,
        },
        upload: { workers: 2, transport, maxBytes: maxBytes ?? null },
        latency: { idleRequests: idleSamples?.length ?? 1, reachabilityCheck: false },
      },
      result: { includeRawSamples: true },
    },
    {
      capabilities: {
        xhrUpload: true,
        workers: true,
        fetchRequestStreaming: transport === "fetch-stream",
        fetchResponseStreaming: true,
        abortController: true,
      },
    },
  );
  const times: number[] = [];
  engine.on("sample", ({ sample }) => times.push(sample.endedAtMs));
  const run = engine.run();
  if (stopAt) setTimeout(() => engine.stop(), stopAt);
  await vi.runAllTimersAsync();
  const result = await run;
  expect(peak).toBeLessThanOrEqual(1);
  expect(ids.size).toBe(1);
  expect([...ids][0]).toMatch(/^[\w-]{21}[AQgw]$/);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  return { polls, pollTimes, puts, endedAt: times.at(-1)!, ...result };
}

it("uses the server clock across ports and resets the error streak on success", async () => {
  expect(await measure({ errors: [3, 4, 6, 7] })).toMatchObject({
    ok: true,
    result: {
      upload: { bitsPerSecond: 1_000_000 },
      diagnostics: {
        stopReason: { download: null, upload: "stable" },
        variability: { download: null, upload: { variable: false } },
        uploadCounting: "server",
        uploadCountingFallback: null,
      },
    },
  });
});

it("switches the whole measurement to worker counts after three consecutive 404s", async () => {
  expect(
    await measure({ phase: "download", errors: [14, 15, 16], idleRttMs: 40 }),
  ).toMatchObject({
    ok: true,
    polls: 16,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "http-error", status: 404, atMs: 4001 },
        stopReason: { download: "stable" },
      },
    },
  });
});

it("keeps at most one slow poll in flight", async () => {
  expect(await measure({ delayMs: 350 })).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server", uploadCountingFallback: null } },
  });
});

it("waits for worker progress and tolerates startup 404s until the sink reads its first byte", async () => {
  const run = await measure({ progressMs: 900, sinkMs: 1900 });
  expect(run.pollTimes[0]).toBe(1150);
  expect(run).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server", uploadReceiptsStartMs: 1900 } },
  });
});

it("falls back after the warmup plus eight RTTs without a first receipt", async () => {
  expect(
    await measure({ phase: "download", progressMs: 900, sinkMs: 5000, idleRttMs: 40 }),
  ).toMatchObject({
    pollTimes: [
      1150, 1400, 1650, 1900, 2150, 2400, 2650, 2900, 3150, 3400, 3650, 3900, 4150,
    ],
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadReceiptsStartMs: null,
        downloadCountingFallback: { reason: "no-first-receipt", atMs: 4220 },
      },
    },
  });
});

// Each of the two workers reports this much every 500 ms; warmup ends at 3 s.
const steps = (at: number) => (at < 2400 ? 1_000_000 : 2_000_000);
it.each([
  ["steady line", (at: number) => (at < 3400 ? 2_000_000 : 0)],
  ["line whose rate rose in warmup", (at: number) => (at < 3400 ? steps(at) : 0)],
  [
    "line that delivers a few late bytes",
    (at: number) => (at < 3400 ? 2_000_000 : at > 4000 && at < 5000 ? 64_000 : 0),
  ],
  [
    "line whose rate rose in warmup and that delivers a few late bytes",
    (at: number) => (at < 3400 ? steps(at) : at > 4000 && at < 5000 ? 26_000 : 0),
  ],
])(
  "reports no download when every connection stalls after warmup: a %s",
  async (_, browserBytes) => {
    expect(
      await measure({
        phase: "download",
        endpoint: false,
        idleRttMs: 20,
        browserBytes,
        both: true,
      }),
    ).toMatchObject({
      ok: true,
      result: {
        download: null,
        upload: { bitsPerSecond: expect.any(Number) },
        diagnostics: {
          unmeasured: { download: "too-little-data", upload: null },
          variability: { download: null, upload: { varied: false } },
        },
      },
    });
  },
);

it.each([
  ["at any speed", 1000],
  ["on a slow line", 200],
])(
  "reports no upload when the server's count freezes as warmup ends: %s",
  async (_, scale) => {
    // The last reading, taken just after warmup, still ends inside it.
    expect(
      await measure({ idleRttMs: 40, both: true, freezeAfter: 12, scale }),
    ).toMatchObject({
      ok: true,
      result: {
        upload: null,
        diagnostics: { unmeasured: { download: null, upload: "too-little-data" } },
      },
    });
  },
);

it("reports no upload when all but a trickle stops just after warmup", async () => {
  // The reading that crosses out of warmup still carries the full rate.
  expect(
    await measure({ idleRttMs: 40, both: true, freezeAfter: 13, trickle: 0.007 }),
  ).toMatchObject({
    ok: true,
    result: {
      upload: null,
      diagnostics: { unmeasured: { download: null, upload: "too-little-data" } },
    },
  });
});

it.each([
  [40, false],
  [90, true],
])(
  "an upload that rose while latency read %i ms is on a changing line: %s",
  async (loadedMs, varied) => {
    // At idle latency, loss holds it back, which says nothing about the line.
    expect(
      await measure({ idleRttMs: 40, loadedMs, scale: 1000, changesAfter: 14 }),
    ).toMatchObject({
      ok: true,
      result: { diagnostics: { variability: { upload: { varied } } } },
    });
  },
);

it.each([
  [
    "one report after warmup",
    {
      browserBytes: (at) => (at < 3000 || at === 4001 ? 1e4 : 0),
      maxDurationMs: 4600,
    },
  ],
  [
    "two reports that arrive faster than the line",
    {
      browserBytes: (at) => (at < 3000 ? 1e5 : at === 4001 || at === 4501 ? 1.5e5 : 0),
    },
  ],
  [
    "reports held back in warmup that catch up after it",
    {
      browserBytes: (at) =>
        at === 1 ? 1 : at === 1001 ? 1e4 : at < 3501 ? 1e5 : 1.3e5,
      maxDurationMs: 4501,
    },
  ],
  ["a cap inside warmup", { browserBytes: 1e4, maxDurationMs: 2500 }],
] satisfies [string, Parameters<typeof measure>[0]][])(
  "reports no browser-counted download on a slow line: %s",
  async (_, options) => {
    expect(
      await measure({
        phase: "download",
        idleRttMs: 40,
        uncountedAt: 1,
        both: true,
        ...options,
      }),
    ).toMatchObject({
      ok: true,
      result: {
        download: null,
        diagnostics: { unmeasured: { download: "no-reliable-count" } },
      },
    });
  },
);

it("keeps a fast browser-counted download capped inside warmup", async () => {
  expect(
    await measure({
      phase: "download",
      idleRttMs: 40,
      uncountedAt: 1,
      browserBytes: 2e6,
      maxDurationMs: 2500,
    }),
  ).toMatchObject({
    ok: true,
    result: { download: { bitsPerSecond: expect.any(Number) } },
  });
});

it("keeps a slow upload's browser count out of a stopped test", async () => {
  // Socket buffers take 100 Mbit/s while no request is answered.
  expect(
    await measure({ sinkMs: 30_000, idleRttMs: 20, browserBytes: 3e6, stopAt: 4500 }),
  ).toMatchObject({
    ok: false,
    error: { code: "aborted" },
    partial: {
      completedPhases: { upload: null },
      diagnostics: { unmeasured: { upload: "no-reliable-count" } },
    },
  });
});

it("says why the server's counts gave out in a stopped test too", async () => {
  expect(
    await measure({ uncountedAt: 1, idleRttMs: 20, browserBytes: 3e6, stopAt: 4500 }),
  ).toMatchObject({
    partial: {
      diagnostics: {
        unmeasured: { upload: "no-reliable-count" },
        uploadCountingFallback: {
          reason: "server-uncounted",
          detail: "shared-connection",
        },
      },
    },
  });
});

// Socket buffers swallow a burst, then the count waits for them to drain.
const lumps = (at: number) => (Math.floor(at / 1500) % 2 ? 300_000 : 900_000);

it("doesn't judge a slow upload by its bins when it ran on in fast browser counts", async () => {
  const run = await measure({
    idleRttMs: 40,
    both: true,
    // 1.2 Mbit/s, then 2.4. The receipts give out at 6 s and the browser counts 19.
    scale: 120,
    changesAfter: 14,
    errors: [26, 27, 28],
    browserBytes: lumps,
  });
  if (!run.ok) throw run.error;
  const { uploadCounting, variability } = run.result.diagnostics;
  expect(uploadCounting).toBe("server");
  expect(variability.download?.varied).toBe(false);
});

it("doesn't take a browser's lumpy upload counts for a changing line", async () => {
  const run = await measure({
    phase: "upload",
    endpoint: false,
    idleRttMs: 20,
    browserBytes: lumps,
    both: true,
  });
  expect(run).toMatchObject({
    ok: true,
    result: { diagnostics: { variability: { download: { varied: false } } } },
  });
});

it.each([
  [80, true],
  [120, false],
])(
  "at %i ms, a doubled upload shows a changing line: %s",
  async (idleRttMs, varied) => {
    // From 100 ms on, an upload's bins vary on a steady line too.
    expect(await measure({ idleRttMs, scale: 1000, changesAfter: 16 })).toMatchObject({
      ok: true,
      result: { diagnostics: { variability: { upload: { varied } } } },
    });
  },
);

// At 100 ms an upload's own bins can't show a change, so only the download tells it.
it.each([20, 100])(
  "runs a flat upload on after a download that changed, at %i ms",
  async (idleRttMs) => {
    const seconds = async (browserBytes: (at: number) => number) => {
      const run = await measure({
        phase: "download",
        endpoint: false,
        idleRttMs,
        browserBytes,
        both: true,
      });
      if (!run.ok) throw run.error;
      return run.result.upload!.durationMs / 1000;
    };
    expect(await seconds(() => 2_000_000)).toBeLessThan(6);
    expect(await seconds(steps)).toBeGreaterThan(9);
  },
);

it.each([
  ["was full", 100, true],
  ["was empty", 21, false],
  ["had drained by the end", (at: number) => (at < 2000 ? 80 : 21), false],
] as const)("a download that fell while the queue %s", async (_, loadedMs, varied) => {
  const run = await measure({
    phase: "download",
    endpoint: false,
    idleRttMs: 20,
    loadedMs,
    // It fell in warmup, so the measured bins hold still.
    browserBytes: (at) => (at < 2000 ? 2_000_000 : 1_000_000),
  });
  expect(run).toMatchObject({
    ok: true,
    result: { diagnostics: { variability: { download: { varied } } } },
  });
});

// The median reads 33 ms over idle until 14 s.
const dips = (at: number) => (at < 7000 ? 73 : 40);

it.each([
  [
    "download that fell when latency dips later",
    {
      phase: "download",
      endpoint: false,
      browserBytes: (at) => (at < 4000 ? 2e6 : 1e6),
      loadedMs: dips,
    },
  ],
  [
    "upload that rose when latency dips later",
    { scale: 1000, changesAfter: 14, loadedMs: dips },
  ],
  [
    "upload that fell from 8 to 2 Mbit/s, too slow to judge by its bins",
    { scale: 800, freezeAfter: 13, trickle: 0.25, loadedMs: 80 },
  ],
] satisfies [string, Parameters<typeof measure>[0]][])(
  "stays on a changing line after running on: %s",
  async (_, options) => {
    const run = await measure({ idleRttMs: 40, ...options });
    if (!run.ok) throw run.error;
    const { variability } = run.result.diagnostics;
    expect((variability.download ?? variability.upload)?.varied).toBe(true);
  },
);

it("reads the level a download fell to after it had run on for a smaller step", async () => {
  // A 12% step keeps its mean moving at 8 s; the fall and the full queue come after.
  const run = await measure({
    phase: "download",
    endpoint: false,
    idleRttMs: 40,
    loadedMs: (at) => (at < 5000 ? 40 : 80),
    browserBytes: (at) => (at < 4000 ? 500_000 : at < 8000 ? 440_000 : 250_000),
  });
  if (!run.ok) throw run.error;
  // 8 Mbit/s; the mean is 10.
  expect(run.result.download?.bitsPerSecond).toBeLessThan(8.1e6);
});

it.each([
  [6600, 0],
  [7600, 0],
  [10_100, 0],
  // A last packet arrives two seconds later.
  [7600, 1440],
])(
  "keeps the rate of a changing download whose line drops out at %i ms, but for %i bytes",
  async (dropsAt, straggler) => {
    const run = await measure({
      phase: "download",
      endpoint: false,
      idleRttMs: 20,
      loadedMs: 80,
      // 128 Mbit/s, then 64.
      browserBytes: (at) =>
        at < 2500 ? 4e6 : at < dropsAt ? 2e6 : at === 9501 ? straggler : 0,
    });
    if (!run.ok) throw run.error;
    const { download, diagnostics } = run.result;
    expect(download?.bitsPerSecond).toBeCloseTo(64e6, -5);
    expect(diagnostics.variability.download?.varied).toBe(true);
    expect(download?.durationMs).toBeLessThan(dropsAt);
    // Three silent seconds end it, not the 28 s budget.
    expect(run.endedAt).toBeLessThan(dropsAt + 6000);
  },
);

it.each([
  // 10% noise keeps it from stopping early.
  [
    "steady line that dies",
    20,
    (at) => (at < 5800 ? 625_000 + ((at * 7919) % 125_000) - 62_500 : 0),
  ],
  [
    "line that slows from 24 Mbit/s to 16 and dies",
    20,
    (at) => (at < 3400 ? 1e6 : at < 3900 ? 750_000 : at < 4400 ? 5e5 : 0),
  ],
  // Under 1% of the first second, but not of warmup: slow, not silent.
  [
    "line that slows from 512 Mbit/s to 100 and 4",
    4,
    (at) => (at < 1000 ? 16_000_000 : at < 5000 ? 3_125_000 : 125_000),
  ],
] satisfies [string, number, (at: number) => number][])(
  "reads the last rate of a %s: %d Mbit/s",
  async (_, mbps, browserBytes) => {
    const run = await measure({
      phase: "download",
      endpoint: false,
      idleRttMs: 20,
      loadedMs: 80,
      browserBytes,
    });
    if (!run.ok) throw run.error;
    const read = run.result.download!.bitsPerSecond / 1e6;
    expect(Math.abs(read / mbps - 1)).toBeLessThan(0.1);
  },
);

it("doesn't take the gaps between a browser's upload counts for silence", async () => {
  // 5 Mbit/s: each socket fills its 4 MB buffer, then takes 625 kB every 2 s.
  const run = await measure({
    endpoint: false,
    idleRttMs: 20,
    browserBytes: (at) => (at === 1 ? 4_000_000 : at % 2000 === 501 ? 625_000 : 0),
  });
  if (!run.ok) throw run.error;
  expect(run.result.upload?.bitsPerSecond).toBeCloseTo(5e6, -5);
});

it("doesn't take a browser-counted line that dies for a slow one", async () => {
  // 48 Mbit/s for a second, then 8, and a last packet later; the server can't count it.
  const run = await measure({
    phase: "download",
    idleRttMs: 40,
    loadedMs: 90,
    uncountedAt: 1,
    browserBytes: (at) =>
      at < 1000 ? 1_500_000 : at < 5800 ? 250_000 : at === 8001 ? 1440 : 0,
  });
  if (!run.ok) throw run.error;
  expect(run.result.download?.bitsPerSecond).toBeCloseTo(8e6, -6);
});

it("keeps a download that all came at once, under a 1 s cap", async () => {
  const run = await measure({
    phase: "download",
    endpoint: false,
    idleRttMs: 20,
    maxDurationMs: 1000,
    browserBytes: (at) => (at === 1 ? 1e6 : 0),
  });
  if (!run.ok) throw run.error;
  expect(run.result.download?.bitsPerSecond).toBeCloseTo(16e6, -5);
});

it("keeps the rate of a burst line whose cap leaves an empty sliver of a bin", async () => {
  const run = await measure({
    phase: "download",
    endpoint: false,
    idleRttMs: 20,
    loadedMs: 80,
    maxDurationMs: 3550,
    browserBytes: (at) => (at < 1000 ? 4e6 : 1e6),
  });
  if (!run.ok) throw run.error;
  expect(run.result.download?.bitsPerSecond).toBeCloseTo(32e6, -5);
});

it("keeps the rate of a changing download when the server's count stops too", async () => {
  // 32 Mbit/s, then 16 from 2.4 s; nothing arrives after 7.6 s.
  const run = await measure({
    phase: "download",
    idleRttMs: 40,
    loadedMs: 100,
    scale: 3200,
    changesAfter: 10,
    changesTo: 0.5,
    freezeAfter: 32,
    trickle: 0,
    browserBytes: (at) => (at < 2400 ? 1e6 : at < 7600 ? 5e5 : 0),
  });
  if (!run.ok) throw run.error;
  const { download, diagnostics } = run.result;
  expect(diagnostics.downloadCounting).toBe("server");
  expect(download?.bitsPerSecond).toBeGreaterThan(15e6);
  expect(download?.bitsPerSecond).toBeLessThan(17e6);
});

it("takes back a rise that made the phase run on once the next level drops back", async () => {
  // A policer's burst, then 19.2 Mbit/s; a quarter of the report at 6 s comes 500 ms late.
  const late = (at: number) => (at < 5900 || at > 6900 ? 0 : at < 6400 ? -0.25 : 0.25);
  const run = await measure({
    phase: "download",
    endpoint: false,
    idleRttMs: 20,
    loadedMs: 21,
    browserBytes: (at) => (at < 2500 ? 1_800_000 : 600_000 * (1 + late(at))),
  });
  if (!run.ok) throw run.error;
  const { download, diagnostics } = run.result;
  expect(diagnostics.variability.download?.varied).toBe(false);
  expect(download?.bitsPerSecond).toBeCloseTo(19.2e6, -5);
});

it("doesn't take slow start for a change without an idle latency to time it by", async () => {
  const run = await measure({
    phase: "download",
    endpoint: false,
    browserBytes: (at) => (at < 2500 ? 1_000_000 : 2_000_000),
  });
  if (!run.ok) throw run.error;
  expect(run.result.download?.bitsPerSecond).toBe(64e6);
});

it("gives a changing download the range its rate averages", async () => {
  const run = await measure({
    phase: "download",
    endpoint: false,
    idleRttMs: 20,
    browserBytes: steps,
  });
  if (!run.ok) throw run.error;
  const { download, diagnostics } = run.result;
  const range = diagnostics.variability.download;
  expect(range).toMatchObject({ low: 32e6, varied: true });
  expect(download!.bitsPerSecond).toBeGreaterThan(range!.low!);
  expect(download!.bitsPerSecond).toBeLessThan(range!.high!);
});

// Whether an upload whose receipts gave out is slow comes from what the server
// confirmed: receipts across two readings, else answered requests' bodies.
it.each([
  ["receipts at 1 Gbit/s", { errors: [3, 4, 5], scale: 100_000 }],
  ["answered requests at 16 Mbit/s", { sinkMs: 5000, answered: 1_000_000 }],
] satisfies [string, Parameters<typeof measure>[0]][])(
  "falls back to browser counts on a fast upload: %s",
  async (_, options) => {
    expect(await measure({ progressMs: 900, ...options })).toMatchObject({
      ok: true,
      result: {
        diagnostics: {
          uploadCounting: "client",
          uploadCountingFallback: { reason: expect.any(String) },
        },
      },
    });
  },
);

it.each([
  ["receipts at 10 kbit/s", { errors: [3, 4, 5], scale: 1 }],
  ["answered requests at 16 kbit/s", { sinkMs: 5000, answered: 1000 }],
] satisfies [string, Parameters<typeof measure>[0]][])(
  "reports no rate for a slow upload: %s",
  async (_, options) => {
    expect(await measure({ progressMs: 900, ...options })).toMatchObject({
      ok: false,
      error: { code: "upload-failed" },
    });
  },
);

it("trusts receipts as evidence only once they carried a block", async () => {
  // Two readings at 5 Mbit/s, 150 kB apart: too few to outrank answered bodies
  // at 16 kbit/s, so the upload counts as slow.
  expect(
    await measure({ progressMs: 900, errors: [3, 4, 5], scale: 500, answered: 1000 }),
  ).toMatchObject({ ok: false, error: { code: "upload-failed" } });
});

it("reports no upload rather than browser counts when its receipts never arrive", async () => {
  expect(await measure({ progressMs: 900, sinkMs: 5000 })).toMatchObject({
    ok: false,
    error: {
      code: "upload-failed",
      message: "Couldn't measure your upload speed reliably on this connection.",
      cause: { cause: expect.stringContaining("(no-first-receipt)") },
    },
  });
});

it("doesn't retry a streaming upload over XHR when only its receipts failed", async () => {
  expect(
    await measure({ progressMs: 900, sinkMs: 5000, transport: "fetch-stream" }),
  ).toMatchObject({
    ok: false,
    puts: 0,
    error: {
      code: "upload-failed",
      message: "Couldn't measure your upload speed reliably on this connection.",
      cause: { cause: expect.stringContaining("(no-first-receipt)") },
    },
  });
});

it("keeps an upload's measured server bins when its receipts stop, and says why", async () => {
  expect(await measure({ errors: [15, 16, 17] })).toMatchObject({
    ok: true,
    polls: 17,
    result: {
      diagnostics: {
        uploadCounting: "server",
        uploadCountingFallback: { reason: "http-error", status: 404 },
      },
    },
  });
});

it("allows the warmup plus eight idle RTTs for the first receipt on long paths", async () => {
  expect(await measure({ sinkMs: 7700, idleRttMs: 600 })).toMatchObject({
    ok: true,
    result: { diagnostics: { uploadCounting: "server", uploadReceiptsStartMs: 7751 } },
  });
});

it("keeps server counting when each receipt takes two seconds on a satellite link", async () => {
  expect(await measure({ delayMs: 2000, idleRttMs: 600, scale: 1000 })).toMatchObject({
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
    await measure({
      phase: "download",
      errors: [1, 2, 3],
      failure: "timeout",
      idleRttMs: 600,
    }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "no-first-receipt", atMs: 7801 },
      },
    },
  });
});

it("lets one late poll run for three six-RTT timeouts before failing", async () => {
  expect(
    await measure({
      phase: "download",
      errors: [2, 3, 4],
      failure: "timeout",
      idleRttMs: 400,
    }),
  ).toMatchObject({
    ok: true,
    polls: 2,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "timeout", atMs: 7701 },
      },
    },
  });
});

it.each([
  [429, { reason: "http-429", status: 429, atMs: 1001 }, 4],
  ["network", { reason: "network", atMs: 1001 }, 4],
  ["invalid", { reason: "invalid-receipt", atMs: 1001 }, 4],
  // One poll that outlasts three timeouts fails as three would.
  ["timeout", { reason: "timeout", atMs: 6501 }, 2],
] as const)(
  "reports the third consecutive %s failure after a receipt",
  async (failure, fallback, polls) => {
    const outcome = await measure({
      phase: "download",
      errors: [2, 3, 4],
      failure,
      idleRttMs: 40,
    });
    expect(outcome).toMatchObject({
      ok: true,
      polls,
      result: {
        diagnostics: { downloadCounting: "client", downloadCountingFallback: fallback },
      },
    });
  },
);

it("explains a byte cap before the first receipt pair", async () => {
  expect(await measure({ maxBytes: 1500 })).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        uploadCounting: "client",
        uploadCountingFallback: { reason: "insufficient-receipts", atMs: 501 },
      },
    },
  });
});

it("counts downloads from receipts, and only in-order counts move the window ends", async () => {
  const download = await measure({ phase: "download", idleRttMs: 40 });
  expect(download).toMatchObject({
    ok: true,
    result: {
      download: { bitsPerSecond: 10000 },
      diagnostics: {
        downloadCounting: "server",
        downloadCountingFallback: null,
        downloadReceiptsStartMs: expect.any(Number),
        measurementBasis: { download: "server download receipts" },
        uploadCounting: "client",
      },
    },
  });
  // A short read as the window opens: upload receipts count in-order bytes,
  // so the window start moves past it. Download receipts include SACKed data,
  // so a short read is real and the window keeps its first reading.
  const upload = await measure({ holdAt: 13, scale: 1000 });
  const held = await measure({ phase: "download", idleRttMs: 40, holdAt: 13 });
  expect(upload.ok && upload.result.upload?.bitsPerSecond).toBe(10_000_000);
  expect(held.ok && held.result.download?.bitsPerSecond).toBeGreaterThan(10000);
});

it("reads latency under load only once the line is full", async () => {
  const loadedMs = (at: number) => (at < 3000 ? 25 : 120);
  expect(await measure({ idleRttMs: 20, loadedMs })).toMatchObject({
    ok: true,
    result: { latency: { underUploadLoad: { minMs: 120, medianMs: 120 } } },
  });
});

it("runs a very slow upload on until its receipts carry a block", async () => {
  // 0.2 Mbit/s carries 200 kB by the 8 s cap.
  const run = await measure({ scale: 20, idleRttMs: 20 });
  expect(run).toMatchObject({
    ok: true,
    result: { upload: { bitsPerSecond: 200_000 } },
  });
  expect(run.endedAt).toBeGreaterThan(10_000);
  expect(run.endedAt).toBeLessThan(12_000);
});

it("counts a slow upload without receipts by the requests the server answered", async () => {
  // The browser counts 1.6 Mbit/s into its socket buffers; 0.8 arrive.
  const run = await measure({
    endpoint: false,
    browserBytes: 50_000,
    answered: 25_000,
  });
  if (!run.ok) throw run.error;
  expect(run.result.upload!.bitsPerSecond).toBeLessThan(900_000);
  // No answer in the whole phase: nothing shows what arrived.
  expect(await measure({ endpoint: false, browserBytes: 1000 })).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("Couldn't measure your upload") },
  });
});

it("reports no upload rate when its receipts carry under one block", async () => {
  // At 10 kbit/s the whole upload counts a few kilobytes: lumps that size read 50% off.
  expect(await measure({ scale: 1 })).toMatchObject({
    ok: false,
    error: {
      code: "upload-failed",
      message: "Couldn't measure your upload speed reliably on this connection.",
      cause: { cause: expect.stringContaining("under 250000 bytes") },
    },
  });
});

it.each([
  ["an upload too thin to count", "upload", { scale: 1 }, "too-little-data"],
  ["a slow upload without receipts", "upload", { sinkMs: 60_000 }, "no-reliable-count"],
  [
    "a slow download without receipts",
    "download",
    { idleRttMs: 40, progressMs: 900, sinkMs: 5000, browserBytes: 500 },
    "no-reliable-count",
  ],
  // A server 3 ms away whose probes all take 40 ms looks like a proxy.
  [
    "a slow direct download behind a slow latency endpoint",
    "download",
    { idleRttMs: 40, minRttMs: 3, browserBytes: 500 },
    "no-reliable-count",
  ],
] satisfies [string, "download" | "upload", Parameters<typeof measure>[0], string][])(
  "keeps the measured direction beside %s",
  async (_, phase, options, reason) => {
    const other = phase === "download" ? "upload" : "download";
    expect(await measure({ phase, both: true, ...options })).toMatchObject({
      ok: true,
      result: {
        [phase]: null,
        [other]: { bitsPerSecond: 6_400_000 },
        diagnostics: {
          unmeasured: { [phase]: reason, [other]: null },
          variability: { [phase]: null },
        },
      },
    });
  },
);

it("counts a slow upload from its first receipt, moving no edge to a lump", async () => {
  // At 1 Mbit/s a bin holds far less than one block: the rate runs from the
  // phase's first receipt, not from the short read at the measured start.
  const slow = await measure({ holdAt: 13 });
  expect(slow.ok && slow.result.upload?.bitsPerSecond).toBe(1_000_000);
});

it("reports the download's retransmitted share after warmup from receipts that carry it", async () => {
  // The warmup burst is left out.
  const lossy = await measure({ phase: "download", idleRttMs: 40, resent: 10 });
  expect(lossy.ok && lossy.result.diagnostics.loss).toEqual({
    download: { retransmitRate: 0.01, basis: "server" },
  });
  const older = await measure({ phase: "download", idleRttMs: 40 });
  expect(older.ok && older.result.diagnostics.loss).toEqual({ download: null });
  // Browser counting reports none, even when receipts carried it before falling back.
  const proxied = await measure({
    phase: "download",
    idleRttMs: 40,
    resent: 10,
    registered: 1,
  });
  expect(proxied.ok && proxied.result.diagnostics.loss).toEqual({ download: null });
});

it("reads only loss on a short path, and only from a server as close as the browser says", async () => {
  const short = { phase: "download", idleRttMs: 10, resent: 10 } as const;
  const direct = await measure({ ...short, minRttMs: 8 });
  expect(direct).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "short-path" },
        loss: { download: { retransmitRate: 0.01, basis: "server" } },
      },
    },
  });
  const without = await measure({ phase: "download", idleRttMs: 10, endpoint: false });
  expect(direct.ok && direct.result.download?.bitsPerSecond).toBe(
    without.ok && without.result.download?.bitsPerSecond,
  );
  // A proxy beside the server, a server without the counters, a refused test.
  for (const options of [
    { ...short, minRttMs: 0.2 },
    { phase: "download", idleRttMs: 10, minRttMs: 8 } as const,
    { ...short, minRttMs: 8, uncountedAt: 2 },
  ]) {
    const none = await measure(options);
    expect(none.ok && none.result.diagnostics.loss).toEqual({ download: null });
    expect(none.ok && none.result.download?.bitsPerSecond).toBe(
      without.ok && without.result.download?.bitsPerSecond,
    );
  }
});

it("falls back at once with the server's reason when it can't count the test", async () => {
  expect(
    await measure({ phase: "download", idleRttMs: 40, uncountedAt: 3 }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: {
          reason: "server-uncounted",
          detail: "shared-connection",
          atMs: 751,
        },
        loss: { download: null },
      },
    },
  });
});

it("falls back to browser download counts with a reason", async () => {
  expect(
    await measure({ phase: "download", idleRttMs: 40, progressMs: 900, sinkMs: 5000 }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadReceiptsStartMs: null,
        downloadCountingFallback: { reason: "no-first-receipt", atMs: 4220 },
        measurementBasis: { download: expect.not.stringContaining("receipts") },
      },
    },
  });
});

it("reports no download rate when receipts never came on a slow line", async () => {
  // Browser counts read 22% high on a 0.25 Mbit/s download: no fallback to them.
  const slow = await measure({
    phase: "download",
    idleRttMs: 40,
    progressMs: 900,
    sinkMs: 5000,
    browserBytes: 500,
  });
  expect(slow.ok).toBe(false);
  expect(!slow.ok && slow.error).toMatchObject({
    code: "download-failed",
    message: "Couldn't measure your download speed reliably on this connection.",
    cause: { cause: expect.stringContaining("no-first-receipt") },
  });
});

it("falls back when the server registered fewer downloads than responded", async () => {
  expect(
    await measure({ phase: "download", idleRttMs: 40, registered: 1 }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "registration-mismatch", atMs: 251 },
      },
    },
  });
});

it.each([
  [2, "server"],
  [1, "client"],
])(
  "checks at the end that a response after the last poll was registered (%i registered)",
  async (registered, counting) => {
    vi.useFakeTimers();
    let requests = 1;
    vi.stubGlobal("fetch", () =>
      Promise.resolve(Response.json({ bytes: 100, serverMs: 10, nowMs: 11, requests })),
    );
    const { sampling } = normalizeConfig({
      targets: { download: "/d", upload: "/u" },
    }).test;
    const run = new MeasurementRun("download", sampling, false, () => 0);
    const receipts = new Receipts(
      run,
      "download",
      "https://probe.test/r",
      0,
      0,
      undefined,
      2,
    );
    const stop = new AbortController();
    receipts.responded();
    const polling = receipts.poll(stop.signal, 0);
    await vi.advanceTimersByTimeAsync(300);
    stop.abort();
    await polling;
    run.sample(0, (warmup) => receipts.sample(warmup));
    // The second request responded after the last poll left.
    receipts.responded();
    requests = registered;
    await receipts.confirm(new AbortController().signal, 0);
    expect(run.finish().counting).toBe(counting);
    if (counting === "client") {
      expect(receipts.fallback()).toMatchObject({ reason: "registration-mismatch" });
    }
  },
);

it("falls back when download receipts stop bringing new readings", async () => {
  expect(
    await measure({ phase: "download", idleRttMs: 40, freezeAfter: 4 }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "stale-receipts" },
      },
    },
  });
});

it.each([
  [[20, 25, 30], 25],
  [[30, 35.9, 33], 33],
])(
  "counts the download in the browser on a short path (idle %j ms, median %f)",
  async (idle, median) => {
    expect(await measure({ phase: "download", idleSamples: idle })).toMatchObject({
      ok: true,
      result: {
        latency: { idle: { medianMs: expect.closeTo(median) } },
        diagnostics: {
          loss: { download: null },
          downloadCounting: "client",
          downloadCountingFallback: { reason: "short-path", atMs: 0 },
        },
      },
    });
  },
);

it("counts on the server when jitter drags only the minimum under 36 ms", async () => {
  expect(await measure({ phase: "download", idleSamples: [60, 35, 45] })).toMatchObject(
    {
      ok: true,
      result: {
        diagnostics: {
          downloadCounting: "server",
          downloadCountingFallback: null,
          proxy: { browserMinRttMs: 35, detected: false },
        },
      },
    },
  );
});

// The proxy check reads the median idle RTT, as the short-path gate does, but
// only calls it a proxy when even the fastest probe took 36 ms: below that,
// HTTP time alone can open the gap on a direct path, so it counts in the
// browser as on a short path.
it.each([
  [
    "a direct path whose HTTP probes are slow (fast line)",
    [12, 38, 40, 41, 44],
    3,
    200_000,
  ],
  [
    "a direct path whose HTTP probes are slow (slow line)",
    [12, 38, 40, 41, 44],
    3,
    10_000,
  ],
  [
    "a proxy on a jittery path whose fastest probe is under 36 ms",
    [30, 48, 60],
    10,
    200_000,
  ],
] satisfies [string, number[], number, number][])(
  "counts %s in the browser as a short path",
  async (_, idleSamples, minRttMs, browserBytes) => {
    const result = await measure({
      phase: "download",
      idleSamples,
      minRttMs,
      browserBytes,
    });
    expect(result).toMatchObject({
      ok: true,
      result: {
        diagnostics: {
          downloadCounting: "client",
          downloadCountingFallback: { reason: "short-path" },
          proxy: { serverRttMs: minRttMs, detected: false },
        },
      },
    });
    expect(result.ok && result.result.download?.bitsPerSecond).toBeGreaterThan(0);
  },
);

it("suspects a proxy on a jittery path whose fastest probe took 36 ms or more", async () => {
  expect(
    await measure({ phase: "download", idleSamples: [37, 48, 60], minRttMs: 0.2 }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "proxy-suspected" },
        proxy: { browserMinRttMs: 37, serverRttMs: 0.2, detected: true },
      },
    },
  });
});

it("keeps server counting on a satellite-like path whose server RTT matches", async () => {
  expect(
    await measure({
      phase: "download",
      idleSamples: [39, 46, 47, 48, 53],
      minRttMs: 36,
    }),
  ).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        downloadCounting: "server",
        downloadCountingFallback: null,
        proxy: { serverRttMs: 36, detected: false },
      },
    },
  });
});

it("counts downloads in the browser when idle latency was not measured", async () => {
  expect(await measure({ phase: "download" })).toMatchObject({
    ok: true,
    polls: 0,
    result: {
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "short-path", atMs: 0 },
      },
    },
  });
});

it("reports an absent download endpoint", async () => {
  expect(
    await measure({ phase: "download", idleRttMs: 40, endpoint: false }),
  ).toMatchObject({
    polls: 0,
    result: {
      diagnostics: { downloadCountingFallback: { reason: "no-receipts", atMs: 0 } },
    },
  });
});

it.each([
  [36, 11],
  [40, 17],
  [40, 12],
])(
  "keeps direct downloads on receipts at %i ms with %i ms TCP RTT",
  async (idleRttMs, minRttMs) => {
    expect(
      await measure({ phase: "download", idleRttMs, minRttMs, lead: 20_000_000 }),
    ).toMatchObject({
      ok: true,
      result: {
        diagnostics: {
          downloadCounting: "server",
          downloadCountingFallback: null,
          proxy: { browserMinRttMs: idleRttMs, serverRttMs: minRttMs, detected: false },
        },
      },
    });
  },
);

it("switches a proxied download to worker counts on the first receipt", async () => {
  expect(
    await measure({ phase: "download", idleRttMs: 40, minRttMs: 0.2 }),
  ).toMatchObject({
    polls: 1,
    result: {
      download: { bitsPerSecond: 6_400_000 },
      diagnostics: {
        downloadCounting: "client",
        downloadCountingFallback: { reason: "proxy-suspected", atMs: 251 },
        proxy: { browserMinRttMs: 40, serverRttMs: 0.2, detected: true },
      },
    },
  });
});

it.each([
  [40, 0.2, true],
  [18, 0.01, false],
] as const)(
  "flags proxies without switching upload counting at %i ms",
  async (idleRttMs, minRttMs, detected) => {
    expect(await measure({ idleRttMs, minRttMs })).toMatchObject({
      result: {
        diagnostics: {
          uploadCounting: "server",
          proxy: { browserMinRttMs: idleRttMs, serverRttMs: minRttMs, detected },
        },
      },
    });
  },
);

it.each([
  [3468, false],
  [19_116_100, false],
  [19_116_101, true],
] as const)("checks old sink lead of %i bytes after warmup", async (lead, detected) => {
  // At the first warm receipt, workers have 2,800,000 bytes and the server has 3900
  // plus lead. At 800 B/ms and 40 ms, 10 BDP is 320,000 bytes and the limit is 16,320,000.
  const result = await measure({ phase: "download", idleRttMs: 40, lead });
  expect(result).toMatchObject({
    result: {
      diagnostics: {
        downloadCounting: detected ? "client" : "server",
        downloadCountingFallback: detected ? { reason: "proxy-suspected" } : null,
        proxy: { browserMinRttMs: 40, serverRttMs: null, detected },
      },
    },
  });
  expect(result.polls).toBeGreaterThanOrEqual(12);
});
