import { expect, it } from "vitest";

import { normalizeConfig } from "../../config";
import type {
  SpeedTestDiagnostics,
  ThroughputResult,
  UnmeasuredReason,
} from "../../results/resultTypes";
import { planWorkers } from "../phaseTargets";

const origins = [8080, 8478, 8479, 8480, 8481].map((port) => `http://s.test:${port}`);

function uploadSockets(
  downloadMbps: number,
  idleRttMs: number,
  unmeasured: UnmeasuredReason | null = null,
  latency = "http://probe.test/l",
  from = origins,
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
  } as unknown as SpeedTestDiagnostics;
  const urls = from.map((origin) => `${origin}/upload`);
  const config = normalizeConfig({
    targets: { download: "/d", upload: urls, latency },
  });
  const throughput = { bitsPerSecond: downloadMbps * 1e6 } as ThroughputResult;
  return planWorkers(config, diagnostics, "upload", urls, idleRttMs, {
    throughput,
    unmeasured,
  }).length;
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

it("leaves two sockets of the latency origin free for probes and receipts", () => {
  const only = [origins[0]!];
  expect(uploadSockets(100, 20, null, "http://probe.test/l", only)).toBe(6);
  expect(uploadSockets(100, 20, null, `${only[0]}/l`, only)).toBe(4);
});
