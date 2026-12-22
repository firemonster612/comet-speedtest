import { expect, it } from "vitest";

import { normalizeConfig } from "../../config";
import type {
  SpeedTestDiagnostics,
  ThroughputResult,
  UnmeasuredReason,
} from "../../results/resultTypes";
import { canProbe } from "../loadedLatency";
import { planWorkers } from "../phaseTargets";

const origins = [8080, 8478, 8479, 8480, 8481].map((port) => `http://s.test:${port}`);

function uploadSockets(
  downloadMbps: number,
  idleRttMs: number,
  unmeasured: UnmeasuredReason | null = null,
  {
    latency = "http://probe.test/l",
    from = origins,
    workers,
    loadedLatency = true,
  }: {
    latency?: string;
    from?: string[];
    workers?: number;
    loadedLatency?: boolean;
  } = {},
): number {
  const diagnostics = {
    connections: {
      upload: from.map((origin) => ({
        origin,
        protocol: "http/1.1" as const,
        connections: 0,
      })),
    },
    workersRequested: {},
    testSelection: { loadedLatency: { upload: loadedLatency } },
  } as unknown as SpeedTestDiagnostics;
  const urls = from.map((origin) => `${origin}/upload`);
  const config = normalizeConfig({
    targets: { download: "/d", upload: urls, latency: "http://probe.test/l" },
    test: { upload: { ...(workers && { workers }) } },
  });
  const throughput = { bitsPerSecond: downloadMbps * 1e6 } as ThroughputResult;
  const download = { throughput, unmeasured };
  return planWorkers(config, diagnostics, "upload", urls, idleRttMs, download, latency)
    .length;
}

it.each([
  // Slow lines: one socket per origin, not 24 overflowing a small queue.
  [0.25, 600, 5],
  [1, 150, 5],
  [8, 25, 5],
  // The path's bandwidth-delay product at the download rate, 8 packets a socket.
  [100, 20, 21],
  [300, 20, 24],
  [50, 200, 24],
  // Multi-gigabit downloads plan a 2 MiB window per socket.
  [10_000, 20, 12],
])("plans upload sockets after a %s Mbit/s download at %s ms", (mbps, rtt, sockets) => {
  expect(uploadSockets(mbps, rtt)).toBe(sockets);
});

it("keeps the full upload plan without a download rate", () => {
  expect(uploadSockets(0, 20)).toBe(24);
  // A few late bytes of a stalled download.
  expect(uploadSockets(0.5, 50, "too-little-data")).toBe(24);
});

it("leaves two sockets of an origin free while it answers latency probes", () => {
  const from = [origins[0]!];
  // Where the probes really go, which isn't the configured URL when that's blocked.
  const latency = `${from[0]}/l`;
  expect(uploadSockets(100, 20, null, { from })).toBe(6);
  expect(uploadSockets(100, 20, null, { from, latency })).toBe(4);
  expect(uploadSockets(100, 20, null, { from, latency, loadedLatency: false })).toBe(6);
});

it("keeps every socket an explicit count asks for, and then probes no latency there", () => {
  const latency = `${origins[0]}/l`;
  const config = normalizeConfig({
    targets: {
      download: ["http://s.test:8080/d", "http://s.test:8478/d"],
      upload: "/u",
    },
    test: { download: { workers: 12 } },
  });
  const diagnostics = {
    connections: {
      download: origins.slice(0, 2).map((origin) => ({
        origin,
        protocol: "http/1.1" as const,
        connections: 0,
      })),
    },
    workersRequested: {},
    testSelection: { loadedLatency: { download: true } },
  } as unknown as SpeedTestDiagnostics;
  const { download } = config.targets;
  planWorkers(config, diagnostics, "download", download, 20, null, latency);

  expect(diagnostics.connections.download.map((plan) => plan.connections)).toEqual([
    6, 6,
  ]);
  expect(canProbe(diagnostics, "download", latency)).toBe(false);
  expect(canProbe(diagnostics, "download", "http://probe.test/l")).toBe(true);
});
