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
import { nowMs } from "./lifecycle";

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
): Promise<Map<string, string>> {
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
  const [primary, ...extra] = targets;
  if (!primary) return blocked;

  // The primary HEAD/GET gives us a round trip before the idle phase.
  // Keep the configured timeout when no response establishes that bound.
  const started = nowMs();
  const first = await probeReachability(primary[1], latency, signal);
  if (!first.reachable) blocked.set(primary[0], first.reason ?? "no response");
  const rtt = nowMs() - started;
  const probeConfig = first.reachable
    ? { ...latency, timeoutMs: Math.max(500, Math.ceil(4 * rtt)) }
    : latency;
  const retryConfig = first.reachable
    ? { ...latency, timeoutMs: Math.max(1000, Math.ceil(8 * rtt)) }
    : latency;
  await Promise.all(
    extra.map(async ([key, url]) => {
      let probe = await probeReachability(url, probeConfig, signal);
      // A lost handshake can outlast the short probe on an open port.
      if (probe.timedOut) probe = await probeReachability(url, retryConfig, signal);
      if (!probe.reachable) blocked.set(key, probe.reason ?? "no response");
    }),
  );
  return blocked;
}

export function planPhases(
  config: NormalizedSpeedTestConfig,
  diagnostics: SpeedTestDiagnostics,
  blocked: Map<string, string>,
) {
  function plan(phase: ThroughputPhase): string[] {
    const advertised = diagnostics.testSelection.phases.includes(phase)
      ? config.targets[phase]
      : [];
    const urls = advertised.filter((url) => !blocked.has(origin(url)));
    const reachable = countOrigins(urls);
    const count =
      reachable === 0
        ? 0
        : (config.test[phase].workers ??
          Math.min(
            phase === "download" ? 8 : maxWorkers,
            Math.max(minimumDefaultWorkers, reachable),
          ));
    const workerTargets = Array.from(
      { length: count },
      (_, index) => urls[index % urls.length]!,
    );
    diagnostics.workersRequested[phase] = count;
    diagnostics.origins[phase] = {
      advertised: countOrigins(advertised),
      reachable,
      used: 0,
    };
    return workerTargets;
  }
  const targets = { download: plan("download"), upload: plan("upload") };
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
