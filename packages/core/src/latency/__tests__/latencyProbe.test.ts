import { afterEach, describe, expect, it } from "vitest";

import type { NormalizedLatencyConfig } from "../../config";
import type { LatencySample } from "../../results/resultTypes";
import {
  aggregateLatency,
  LatencyCollector,
  probeReachability,
  runIdleLatency,
} from "../latencyProbe";

const config = {
  enabled: true,
  method: "GET",
  timeoutMs: 50,
  idleRequests: 1,
  loadedIntervalMs: 750,
  reachabilityCheck: true,
} as NormalizedLatencyConfig;

const previousFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = previousFetch;
});

function sample(latencyMs: number, ok: boolean): LatencySample {
  return { phase: "idle", startedAtMs: 0, endedAtMs: latencyMs, latencyMs, ok };
}

describe("probeReachability", () => {
  it("reports reachable when the server answers, even with a non-2xx status", async () => {
    globalThis.fetch = (async () =>
      new Response(null, { status: 503 })) as typeof fetch;

    const result = await probeReachability(
      "/probe",
      config,
      new AbortController().signal,
    );

    expect(result).toEqual({ reachable: true, status: 503 });
  });

  it("reports unreachable on a network error", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;

    const result = await probeReachability(
      "/probe",
      config,
      new AbortController().signal,
    );

    expect(result.reachable).toBe(false);
    expect(result.reason).toContain("Failed to fetch");
  });

  it("reports unreachable when the connection hangs past the timeout", async () => {
    globalThis.fetch = ((_input, init: RequestInit | undefined) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      })) as typeof fetch;

    const result = await probeReachability(
      "/probe",
      config,
      new AbortController().signal,
    );

    expect(result.reachable).toBe(false);
    expect(result.reason).toContain("no response within 50 ms");
  });

  it("rethrows as a run abort when the run signal is already aborted", async () => {
    globalThis.fetch = ((_input, init: RequestInit | undefined) =>
      new Promise((_resolve, reject) => {
        const abort = () => reject(new DOMException("Aborted", "AbortError"));
        if (init?.signal?.aborted) {
          abort();
          return;
        }
        init?.signal?.addEventListener("abort", abort, { once: true });
      })) as typeof fetch;

    const controller = new AbortController();
    controller.abort();

    await expect(
      probeReachability("/probe", config, controller.signal),
    ).rejects.toThrow("Run aborted");
  });
});

describe("aggregateLatency and idle probes", () => {
  it("forwards recorded samples and aggregates collected results", () => {
    const emitted: number[] = [];
    const collector = new LatencyCollector((entry) => emitted.push(entry.latencyMs));
    collector.record(sample(10, true));
    collector.record(sample(30, true));

    expect(emitted).toEqual([10, 30]);
    expect(collector.count).toBe(2);
    expect(collector.aggregate().meanMs).toBe(20);
  });

  it("reads the loaded line's latency from probes after warmup, and keeps every sample", () => {
    const collector = new LatencyCollector();
    for (const [endedAtMs, latencyMs] of [
      [1000, 20],
      [2000, 30],
      [3500, 100],
      [4500, 110],
    ] as const)
      collector.record({
        phase: "download",
        startedAtMs: 0,
        endedAtMs,
        latencyMs,
        ok: true,
      });

    expect(collector.aggregate(3000)).toMatchObject({ medianMs: 105, minMs: 100 });
    expect(collector.aggregate(3000).samples).toHaveLength(4);
    // Too short a phase leaves only warmup's.
    expect(collector.aggregate(9000).medianMs).toBe(65);
  });

  it("excludes failed samples from latency statistics and RFC 3393 jitter", () => {
    const result = aggregateLatency([
      sample(10, true),
      sample(30, true),
      sample(999, false),
      sample(20, true),
    ]);

    expect(result.meanMs).toBe(20);
    // Successful series [10, 30, 20]: deltas |30-10|=20, |20-30|=10 -> mean 15.
    expect(result.jitterMs).toBe(15);
    expect(result.samples).toHaveLength(4);
  });

  it("returns null jitter when fewer than two samples succeed", () => {
    expect(aggregateLatency([]).jitterMs).toBeNull();
    expect(aggregateLatency([sample(10, true)]).jitterMs).toBeNull();
  });

  it("computes the fractional central-half IQM for 3 samples", () => {
    const agg = aggregateLatency([
      sample(10, true),
      sample(10, true),
      sample(100, true),
    ]);
    expect(agg.iqmMs).toBeCloseTo(25, 6);
  });

  it("aborts in-flight idle latency without emitting failed samples", async () => {
    const controller = new AbortController();
    const callerReason = new Error("user cancelled");
    const emitted: LatencySample[] = [];
    let fetchCalls = 0;
    let fetchSignal: AbortSignal | undefined;
    globalThis.fetch = (async (_input, init) => {
      fetchCalls += 1;
      fetchSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason ?? new Error("aborted")),
          { once: true },
        );
        queueMicrotask(() => controller.abort(callerReason));
      });
    }) as typeof fetch;

    await expect(
      runIdleLatency(
        "https://speed.example.test/latency",
        config,
        (entry) => emitted.push(entry),
        controller.signal,
      ),
    ).rejects.toThrow("Run aborted");
    expect(fetchCalls).toBe(1);
    expect(fetchSignal?.aborted).toBe(true);
    expect(fetchSignal?.reason).toBe(callerReason);
    expect(emitted).toEqual([]);
  });
});
