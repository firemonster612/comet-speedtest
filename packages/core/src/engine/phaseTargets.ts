import type {
  NormalizedSpeedTestConfig,
  NormalizedTestSelectionConfig,
} from "../config";
import { maxWorkers, minimumDefaultWorkers } from "../config/defaults";
import { probeReachability } from "../latency/latencyProbe";
import type {
  SpeedTestDiagnostics,
  SpeedTestError,
  ThroughputPhase,
} from "../results/resultTypes";
import type { ThroughputPhaseResult } from "./phaseResult";

type Connection = SpeedTestDiagnostics["connections"][ThroughputPhase][number];

function origin(url: string): string {
  return new URL(url).origin;
}

export function countOrigins(urls: string[]): number {
  return new Set(urls.map(origin)).size;
}

export async function probeOrigins(
  config: NormalizedSpeedTestConfig,
  selection: NormalizedTestSelectionConfig,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const targets = new Map<string, string>();
  for (const phase of selection.phases) {
    if (phase === "idle-latency") continue;
    for (const url of config.targets[phase]) {
      if (!targets.has(origin(url))) targets.set(origin(url), url);
    }
  }
  const latency = config.test.latency;
  const latencyOrigin = origin(config.targets.latency);
  const checkLatency =
    latency.enabled &&
    !targets.has(latencyOrigin) &&
    selection.phases.some((phase) =>
      phase === "idle-latency"
        ? latency.idleRequests > 0
        : selection.loadedLatency[phase],
    );
  if (checkLatency) targets.set(latencyOrigin, config.targets.latency);
  const blocked = new Map<string, string>();
  const protocols = new Map<string, Connection["protocol"]>();
  const started = globalThis.performance?.now();
  await Promise.all(
    [...targets].map(async ([key, url]) => {
      const probe = await probeReachability(url, latency, signal);
      if (!probe.reachable) blocked.set(key, probe.reason ?? "no response");
    }),
  );
  // Match this run's probe, never a previous run or another URL on the port.
  for (const [key, url] of targets) {
    if (started === undefined || blocked.has(key) || key.startsWith("http:")) continue;
    const entry = performance.getEntriesByName?.(url, "resource").at(-1) as
      | PerformanceResourceTiming
      | undefined;
    if (!entry || entry.startTime < started) continue;
    const protocol = entry.nextHopProtocol;
    if (protocol === "http/1.1" || protocol === "h3") protocols.set(key, protocol);
  }
  return { blocked, protocols };
}

// At 10 Gbit/s the farm uploaded 9.5 Gbit/s on 5 sockets and 7.7 on 24.
const multiGigabitBps = 2e9;
// Linux sends at most 4 MiB unacknowledged per socket by default; plan on half.
const socketWindowBytes = 2 * 1024 * 1024;
// Below that, each upload socket gets about eight full packets of the path's
// bandwidth-delay product. On a 1 Mbit/s uplink, 24 sockets starting at ten
// packets each overflowed the queue for seconds and stalled receipt polls.
const minSocketWindowBytes = 8 * 1500;

/** HTTP/1.1 browsers open at most this many sockets per origin. */
export const httpSockets = 6;

// Other protocols multiplex one socket.
// An origin that also answers latency probes or receipts keeps two free for
// them: behind busy sockets, a probe times the wait for one.
function sockets(plan: Connection, probed: string[]): number {
  if (plan.protocol !== "http/1.1") return 1;
  return probed.includes(plan.origin) ? httpSockets - 2 : httpSockets;
}

// Keep cycling ordered URLs after the connection budget runs out. The
// four-worker minimum and explicit counts can both exceed that budget.
function assignWorkers(
  urls: string[],
  count: number,
  plans: Connection[],
  probed: string[],
) {
  const byOrigin = new Map(plans.map((plan) => [plan.origin, plan]));
  const workerTargets: string[] = [];
  let fillConnections = plans.some((p) => p.protocol === "http/1.1");
  while (workerTargets.length < count) {
    const before = workerTargets.length;
    for (const url of urls) {
      const plan = byOrigin.get(origin(url))!;
      if (plan.connections < sockets(plan, probed)) plan.connections++;
      else if (fillConnections) continue;
      workerTargets.push(url);
      if (workerTargets.length === count) break;
    }
    if (before === workerTargets.length) fillConnections = false;
  }
  return workerTargets;
}

/**
 * Finds each phase's reachable URLs and their protocols before idle latency.
 * {@link planWorkers} picks the worker count once the RTT is known.
 */
export function planPhases(
  config: NormalizedSpeedTestConfig,
  diagnostics: SpeedTestDiagnostics,
  { blocked, protocols } = {
    blocked: new Map<string, string>(),
    protocols: new Map<string, Connection["protocol"]>(),
  },
) {
  function plan(phase: ThroughputPhase): string[] {
    const advertised = diagnostics.testSelection.phases.includes(phase)
      ? config.targets[phase]
      : [];
    const urls = advertised.filter((url) => !blocked.has(origin(url)));
    const plans = new Map<string, Connection>();
    for (const url of urls) {
      const key = origin(url);
      const protocol = key.startsWith("http:")
        ? "http/1.1"
        : (protocols.get(key) ?? "h2");
      plans.set(key, { origin: key, protocol, connections: 0 });
    }
    diagnostics.connections[phase] = [...plans.values()];
    diagnostics.origins[phase] = {
      advertised: countOrigins(advertised),
      reachable: plans.size,
      used: 0,
    };
    return urls;
  }
  const targets = { download: plan("download"), upload: plan("upload") };
  for (const { protocol } of [
    ...diagnostics.connections.download,
    ...diagnostics.connections.upload,
  ]) {
    const transport = protocol === "http/1.1" ? "h1" : "h2";
    diagnostics.transport =
      diagnostics.transport && diagnostics.transport !== transport
        ? "mixed"
        : transport;
  }
  diagnostics.restricted = blocked.size > 0;
  for (const phase of diagnostics.testSelection.phases) {
    if (phase === "idle-latency") continue;
    if (!targets[phase].length) {
      const target = config.targets[phase][0]!;
      throw unreachable(target, blocked.get(origin(target)));
    }
  }
  const latency = config.targets.latency;
  const reason = blocked.get(origin(latency));
  if (reason === undefined) return { ...targets, latency };
  const fallback = targets.download[0] ?? targets.upload[0];
  if (!fallback) throw unreachable(latency, reason);
  return { ...targets, latency: fallback };
}

/**
 * Assigns a phase's workers to its reachable URLs. Uploads use up to 24
 * sockets of the origins' budget: the browser's send buffer and loss-based
 * congestion control cap each upload socket, and an XHR socket idles while the
 * server answers. More overran shallow queues in the farm. Uploads only add
 * sockets to cover the path's bandwidth-delay product at the download rate, an
 * upper bound on most lines' upload rate: a few packets each, or a large
 * window each after a multi-gigabit download, where the browser's network
 * thread limits upload and every extra socket costs it time. Downloads
 * add one socket per 10 ms of idle RTT, since the server fills a short path
 * with a few flows.
 */
export function planWorkers(
  config: NormalizedSpeedTestConfig,
  diagnostics: SpeedTestDiagnostics,
  phase: ThroughputPhase,
  targets: Record<ThroughputPhase, string[]> & { latency: string },
  idleRttMs: number,
  download: Pick<ThroughputPhaseResult, "throughput" | "unmeasured"> | null,
): string[] {
  // A rough rate will do, but not what trickled in after a stall. 0 is unknown.
  const downloadBitsPerSecond =
    download && download.unmeasured !== "too-little-data"
      ? download.throughput.bitsPerSecond
      : 0;
  const plans = diagnostics.connections[phase];
  const { workers } = config.test[phase];
  const probesLatency =
    config.test.latency.enabled && diagnostics.testSelection.loadedLatency[phase];
  const receipts = config.targets[`${phase}Receipts`];
  // An explicit count keeps every socket it asked for.
  const probed =
    workers === undefined
      ? [
          ...(probesLatency ? [targets.latency] : []),
          ...(receipts ? [receipts] : []),
        ].map(origin)
      : [];
  const budget = plans.reduce((sum, plan) => sum + sockets(plan, probed), 0);
  const window =
    downloadBitsPerSecond >= multiGigabitBps ? socketWindowBytes : minSocketWindowBytes;
  const forPath =
    phase === "download"
      ? Math.min(budget, Math.ceil(idleRttMs / 10))
      : Math.min(
          budget,
          24,
          downloadBitsPerSecond > 0 && idleRttMs > 0
            ? Math.ceil((downloadBitsPerSecond * idleRttMs) / 8000 / window)
            : Infinity,
        );
  const count =
    plans.length === 0
      ? 0
      : (workers ??
        Math.min(maxWorkers, Math.max(minimumDefaultWorkers, plans.length, forPath)));
  const workerTargets = assignWorkers(targets[phase], count, plans, probed);
  diagnostics.connections[phase] = plans.filter((plan) => plan.connections > 0);
  diagnostics.workersRequested[phase] = count;
  return workerTargets;
}

function unreachable(target: string, reason: string | undefined): SpeedTestError {
  return {
    code: "target-unreachable",
    message: `Couldn't reach the test server at ${target} (${reason}). Check that the URL is correct, the server is running, and that it allows requests from this page (CORS).`,
    recoverable: true,
  };
}

/**
 * The protocol of the page's latest finished request to `target`'s origin, such
 * as the reachability probe. Used when no worker request finished during the
 * phase (a download file larger than the phase transfers); the page and its
 * workers share one connection pool per origin.
 */
export function pageProtocol(target: string): string | null {
  if (typeof performance === "undefined" || !("getEntriesByType" in performance)) {
    return null;
  }
  const origin = new URL(target).origin;
  const entry = (
    performance.getEntriesByType("resource") as PerformanceResourceTiming[]
  )
    .filter((timing) => timing.nextHopProtocol && timing.name.startsWith(`${origin}/`))
    .at(-1);
  return entry?.nextHopProtocol ?? null;
}
