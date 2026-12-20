import { afterEach, expect, it, vi } from "vitest";

import type { RuntimeDownloadThroughputConfig } from "../../config";
import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => vi.unstubAllGlobals());

const a = "https://a.test/d";
const b = "https://b.test/d";
const blocked = "https://blocked.test/d";

function stubDownloadWorkers() {
  const starts: string[] = [];
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download") return;
        const { workerId, target } = command.job;
        starts.push(target);
        const data: WorkerEvent = {
          type: "bytes",
          workerId,
          phase: "download",
          bytes: 1000,
          at: performance.now(),
        };
        this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
      }
      terminate() {}
    },
  );
  return starts;
}

function download(
  target: string | string[],
  options: RuntimeDownloadThroughputConfig = {},
  warmupWindowCount = 0,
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
        samplesPerWindow: 1,
        warmupWindowCount,
        measuredWindowCount: 2,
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

it("identifies a byte limit reached before a measured window", async () => {
  const { engine } = download(a, { maxBytes: 1000 }, 2);
  expect(await engine.run()).toMatchObject({
    ok: false,
    error: { code: "download-failed", message: expect.stringContaining("maxBytes") },
    partial: { diagnostics: { dataLimit: { download: { reached: true } } } },
  });
});

it("continues on 443 when the extra data and latency ports are blocked", async () => {
  const starts = stubDownloadWorkers();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url !== a) throw new TypeError("blocked");
    return new Response(null, { status: 204 });
  });
  const engine = createTestSpeedTest({
    targets: {
      download: [a, "https://a.test:8444/d"],
      upload: "/unused",
      latency: "https://a.test:8452/ping",
    },
    test: {
      selection: { phases: ["idle-latency", "download"] },
      latency: { idleRequests: 1 },
      download: { maxBytes: 4000 },
      sampling: { samplesPerWindow: 1, warmupWindowCount: 0, measuredWindowCount: 1 },
    },
  });
  expect(await engine.run()).toMatchObject({
    ok: true,
    result: {
      diagnostics: {
        restricted: true,
        origins: { download: { advertised: 2, reachable: 1, used: 1 } },
      },
    },
  });
  expect(starts).toEqual([a, a, a, a]);
});
