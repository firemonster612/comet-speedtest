import { afterEach, expect, it, vi } from "vitest";

import type { RuntimeUploadThroughputConfig } from "../../config";
import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const plain = "http://plain.test/u";
const tls = "https://tls.test/u";
const third = "https://third.test/u";

async function upload(
  urls: string[],
  config: RuntimeUploadThroughputConfig = {},
  protocols: Record<string, string> = {},
) {
  vi.useFakeTimers();
  const starts: string[] = [];
  const payloads: (Blob | undefined)[] = [];
  const timings: PerformanceEntry[] = [];
  vi.spyOn(performance, "getEntriesByName").mockImplementation((name) =>
    timings.filter((entry) => entry.name === name),
  );
  vi.stubGlobal("fetch", async (name: string) => {
    timings.push({
      name,
      startTime: performance.now(),
      nextHopProtocol: protocols[name] ?? "",
    } as PerformanceResourceTiming);
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-upload") return;
        const { target, workerId, payload } = command.job;
        payloads.push(payload);
        const url = new URL(target);
        starts.push(url.origin + url.pathname);
        this.onmessage?.({
          data: { type: "bytes", workerId, phase: "upload", bytes: 1000, at: 0 },
        } as MessageEvent<WorkerEvent>);
      }
      terminate() {}
    },
  );
  const engine = createTestSpeedTest(
    {
      targets: { download: "/d", upload: urls },
      test: {
        selection: { phases: ["upload"], loadedLatency: false },
        upload: config,
        sampling: { intervalMs: 100, warmupMs: 0, capMs: 200 },
      },
    },
    {
      capabilities: {
        workers: true,
        fetchRequestStreaming: true,
        fetchResponseStreaming: true,
        xhrUpload: true,
        abortController: true,
      },
    },
  );
  const result = engine.run();
  await vi.runAllTimersAsync();
  const outcome = await result;
  if (!outcome.ok) throw new Error(outcome.error.message);
  return { starts, payloads, ...outcome.result.diagnostics };
}

it.each([plain, tls])("uses XHR on every HTTP/1.1 socket of %s", async (url) => {
  expect(await upload([url], {}, { [tls]: "http/1.1" })).toMatchObject({
    workersRequested: { upload: 6 },
    actualTransports: { upload: "xhr-chunked" },
    measurementBasis: { upload: "xhr upload progress events" },
    fallbackReasons: [],
    transport: "h1",
    connections: {
      upload: [{ origin: new URL(url).origin, protocol: "http/1.1", connections: 6 }],
    },
  });
});

it.each(["", "unknown", "h2", "h3"])(
  "multiplexes four workers when the probe reports %j",
  async (protocol) => {
    expect(await upload([tls], {}, { [tls]: protocol })).toMatchObject({
      workersRequested: { upload: 4 },
      actualTransports: { upload: "fetch-stream" },
      transport: "h2",
      connections: {
        upload: [
          {
            origin: "https://tls.test",
            protocol: protocol === "h3" ? "h3" : "h2",
            connections: 1,
          },
        ],
      },
    });
  },
);

it("hands every XHR worker the same payload instead of a copy each", async () => {
  const { payloads } = await upload([plain]);
  expect(payloads).toHaveLength(6);
  expect(new Set(payloads).size).toBe(1);
  expect(payloads[0]?.size).toBe(16 * 1024 * 1024);
});

it("fills available connections round-robin before sharing them", async () => {
  const result = await upload(
    [plain, tls, third],
    { workers: 14 },
    { [tls]: "http/1.1" },
  );
  expect(result).toMatchObject({
    workersRequested: { upload: 14 },
    actualTransports: { upload: "xhr-chunked" },
    transport: "mixed",
    connections: {
      upload: [
        { origin: "http://plain.test", protocol: "http/1.1", connections: 6 },
        { origin: "https://tls.test", protocol: "http/1.1", connections: 6 },
        { origin: "https://third.test", protocol: "h2", connections: 1 },
      ],
    },
  });
  expect(result.starts.slice(0, 13)).toEqual([
    plain,
    tls,
    third,
    ...Array(5).fill([plain, tls]).flat(),
  ]);
});

it("honors a forced fetch upload with fallback disabled", async () => {
  expect(
    await upload([plain], { transport: "fetch-stream", allowFallback: false }),
  ).toMatchObject({
    actualTransports: { upload: "fetch-stream" },
  });
});

it("keeps explicit URL order on multiplexed origins", async () => {
  const alternate = tls + "/other";
  const result = await upload([tls, alternate, third]);
  expect(result.starts).toEqual([tls, alternate, third, tls]);
});

it("uses fetch Blob uploads on HTTP/1.1 only when requested", async () => {
  const result = await upload([plain], { transport: "fetch-blob", workers: 2 });
  expect(result).toMatchObject({
    requestedTransports: { upload: "fetch-blob" },
    actualTransports: { upload: "fetch-blob" },
    measurementBasis: { upload: "completed fetch Blob requests" },
    fallbackReasons: [],
  });
  expect(result.payloads[0]).toBeInstanceOf(Blob);
  expect(result.payloads[1]).toBe(result.payloads[0]);
});
