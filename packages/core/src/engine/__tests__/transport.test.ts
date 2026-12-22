import { afterEach, expect, it, vi } from "vitest";

import type { RuntimeDownloadThroughputConfig } from "../../config";
import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const a = "https://a.test/d";
const b = "https://b.test/d";
const blocked = "https://blocked.test/d";

function stubDownloadWorkers() {
  const starts: string[] = [];
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      private timer: ReturnType<typeof setInterval> | undefined;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download") return;
        const { workerId, target } = command.job;
        // Drop the run's test id, which every target carries.
        const url = new URL(target);
        url.searchParams.delete("cometTest");
        starts.push(url.href);
        const send = () => {
          const data: WorkerEvent = {
            type: "bytes",
            workerId,
            phase: "download",
            bytes: 1000,
            at: performance.now(),
          };
          this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
        };
        send();
        this.timer = setInterval(send, 40);
      }
      terminate() {
        clearInterval(this.timer);
      }
    },
  );
  return starts;
}

function download(
  target: string | string[],
  options: RuntimeDownloadThroughputConfig = {},
  warmupMs = 0,
) {
  const starts = stubDownloadWorkers();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === blocked) throw new TypeError("blocked");
    return new Response(null, { status: 204 });
  });
  const engine = createTestSpeedTest({
    targets: { download: target, upload: "/unused" },
    test: {
      selection: { phases: ["download"], loadedLatency: false },
      download: options,
      sampling: {
        intervalMs: 100,
        warmupMs,
        capMs: 200,
      },
    },
  });
  return { starts, engine };
}

it("drops blocked origins and cycles through the remaining URLs in order", async () => {
  const { starts, engine } = download([a, blocked, b]);
  expect(await engine.run()).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        restricted: true,
        origins: { download: { advertised: 3, reachable: 2, used: 2 } },
      },
    },
  });
  expect(starts).toEqual([a, b, a, b]);
});

it("fails before starting workers when no origin responds", async () => {
  const { starts, engine } = download([blocked]);
  expect(await engine.run()).toMatchObject({
    ok: false,
    error: { code: "target-unreachable" },
    partial: {
      diagnostics: {
        restricted: true,
        origins: { download: { advertised: 1, reachable: 0, used: 0 } },
      },
    },
  });
  expect(starts).toEqual([]);
});

it("uses one worker per reachable origin above four unless overridden", async () => {
  const urls = Array.from(
    { length: 5 },
    (_, i) => "https://speed.test:" + (8000 + i) + "/d",
  );
  const automatic = download([...urls, blocked]);
  await automatic.engine.run();
  expect(automatic.starts).toEqual(urls);
  const fixed = download(urls, { workers: 2 });
  expect(await fixed.engine.run()).toMatchObject({
    ok: true,
    result: { diagnostics: { restricted: false, origins: { download: { used: 2 } } } },
  });
  expect(fixed.starts).toEqual(urls.slice(0, 2));
});

it("keeps four workers for a single URL and stops at the aggregate byte cap", async () => {
  const { starts, engine } = download(a, { maxBytes: 4000 });
  expect(await engine.run()).toMatchObject({
    ok: true,
    result: {
      download: { bytesTransferred: 4000, windows: [{ sampleCount: 1 }] },
      diagnostics: {
        restricted: false,
        origins: { download: { advertised: 1, reachable: 1, used: 1 } },
        dataLimit: { download: { maxBytes: 4000, reached: true } },
      },
    },
  });
  expect(starts).toEqual([a, a, a, a]);
});

it.each([
  [undefined, 1_000_000_000],
  [{ saveData: false, type: "wifi" }, 1_000_000_000],
  [{ saveData: true }, 250_000_000],
  [{ type: "cellular" }, 250_000_000],
] as const)("chooses the data cap for %j", async (connection, maxBytes) => {
  vi.stubGlobal("navigator", { connection });
  expect(await download(a).engine.run()).toMatchObject({
    ok: true,
    result: { diagnostics: { dataLimit: { download: { maxBytes, reached: false } } } },
  });
});

it("respects an explicit opt-out on cellular connections", async () => {
  vi.stubGlobal("navigator", { connection: { type: "cellular" } });
  expect(await download(a, { maxBytes: null }).engine.run()).toMatchObject({
    ok: true,
    result: {
      diagnostics: { dataLimit: { download: { maxBytes: null, reached: false } } },
    },
  });
});

it("uses the partial warmup window if the cap ends the phase immediately", async () => {
  const { engine, starts } = download([a, b], { maxBytes: 1000 }, 800);
  const outcome = await engine.run();
  expect(outcome).toMatchObject({
    ok: true,
    result: {
      download: { bytesTransferred: 1000, windows: [{ sampleCount: 1, warmup: true }] },
      diagnostics: {
        origins: { download: { used: 1 } },
        dataLimit: { download: { reached: true, measuredFromWarmup: true } },
      },
    },
  });
  expect(outcome.ok && outcome.result.download?.bitsPerSecond).toBeGreaterThan(0);
  expect(starts).toEqual([a]);
});

it("uses the latency method and timeout before idle latency", async () => {
  vi.useFakeTimers();
  stubDownloadWorkers();
  const requests: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    requests.push(init.method!);
    return new Promise((resolve, reject) => {
      setTimeout(() => resolve(new Response(null, { status: 204 })), 1500);
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  });
  const engine = createTestSpeedTest({
    targets: { download: a, upload: "/unused" },
    test: {
      selection: { phases: ["idle-latency", "download"], loadedLatency: false },
      latency: { method: "GET", idleRequests: 1 },
      download: { maxBytes: 1000 },
    },
  });
  const run = engine.run();
  await vi.advanceTimersByTimeAsync(1500);
  expect(requests).toEqual(["GET", "GET"]);
  await vi.advanceTimersByTimeAsync(1500);
  expect(await run).toMatchObject({ ok: true });
});

it("fails a dead server after one timeout without taking idle samples", async () => {
  vi.useFakeTimers();
  stubDownloadWorkers();
  const fetch = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const engine = createTestSpeedTest({ targets: { download: a, upload: a } });
  const run = engine.run();
  await vi.advanceTimersByTimeAsync(2500);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await run).toMatchObject({ ok: false, error: { code: "target-unreachable" } });
});

it("wakes the sampler without AbortSignal.any", async () => {
  const any = AbortSignal.any;
  Reflect.set(AbortSignal, "any", undefined);
  try {
    expect(await download(a, { maxBytes: 1000 }).engine.run()).toMatchObject({
      ok: true,
    });
  } finally {
    Reflect.set(AbortSignal, "any", any);
  }
});

it.each([{ type: "cellular" }, { saveData: true }])(
  "preserves explicit byte limits with %j",
  async (connection) => {
    vi.stubGlobal("navigator", { connection });
    const maxBytes = 1_000_000_000;
    expect(await download(a, { maxBytes }).engine.run()).toMatchObject({
      ok: true,
      result: { diagnostics: { dataLimit: { download: { maxBytes } } } },
    });
  },
);

it("uses the first reachable download for idle latency when only the latency port is blocked", async () => {
  const starts = stubDownloadWorkers();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url !== a && url !== b) throw new TypeError("blocked");
    return new Response(null, { status: 204 });
  });
  const engine = createTestSpeedTest({
    targets: {
      download: [a, b],
      upload: "/unused",
      latency: "https://a.test:8452/ping",
    },
    test: {
      selection: { phases: ["idle-latency", "download"] },
      latency: { idleRequests: 1 },
      download: { maxBytes: 4000 },
      sampling: { intervalMs: 500, warmupMs: 0, capMs: 500 },
    },
  });
  expect(await engine.run()).toMatchObject({
    ok: true,
    result: {
      latency: { idle: { samples: [{ ok: true }] } },
      diagnostics: {
        restricted: true,
        origins: { download: { advertised: 2, reachable: 2, used: 2 } },
      },
    },
  });
  expect(starts).toEqual([a, b, a, b]);
});

it.each([
  { bytes: 200_000_000, expected: 2_400_000_000 },
  { bytes: 1_200_000_000, expected: 10_000_000_000 },
  { bytes: 1_200_000_000, ceiling: 3_000_000_000, expected: 3_000_000_000 },
  { bytes: 200_000_000, maxBytes: 1_000_000_000, expected: 1_000_000_000 },
  { bytes: 200_000_000, maxBytes: null, expected: null },
  { bytes: 200_000_000, connection: { saveData: true }, expected: 250_000_000 },
  { bytes: 200_000_000, connection: { type: "cellular" }, expected: 250_000_000 },
])(
  "scales only the automatic cap at $bytes bytes per bin",
  async ({ bytes, expected, ceiling, maxBytes, connection }) => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { connection });
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
        postMessage(command: WorkerCommand) {
          if (command.type !== "start-download") return;
          const { workerId } = command.job;
          // A little data after warmup, too little to reach a limit, gives it a rate.
          for (const [at, size] of [
            [0, bytes],
            [500, bytes],
            [1200, bytes / 20],
          ] as const) {
            setTimeout(
              () =>
                this.onmessage?.({
                  data: { type: "bytes", workerId, phase: "download", at, bytes: size },
                } as MessageEvent<WorkerEvent>),
              at,
            );
          }
        }
        terminate() {}
      },
    );
    const engine = createTestSpeedTest({
      targets: { download: a, upload: "/unused" },
      test: {
        selection: { phases: ["download"], loadedLatency: false },
        latency: { reachabilityCheck: false },
        download: {
          workers: 1,
          ...(maxBytes === undefined ? {} : { maxBytes }),
          ...(ceiling === undefined ? {} : { autoMaxBytes: ceiling }),
        },
        sampling: { intervalMs: 500, warmupMs: 1000, capMs: 1500 },
      },
    });
    const run = engine.run();
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({
      ok: true,
      result: {
        diagnostics: {
          dataLimit: {
            download: { maxBytes: expected, reached: expected === 250_000_000 },
          },
        },
      },
    });
  },
);
