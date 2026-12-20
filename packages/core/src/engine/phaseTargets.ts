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

export interface PhasePlan {
  workerTargets: string[];
  origins: SpeedTestDiagnostics["origins"][ThroughputPhase];
  idleRttMs: number;
  latencyTarget: string;
  dataLimit: SpeedTestDiagnostics["dataLimit"][ThroughputPhase];
  bytesReported: number;
}

export function dataLimit(maxBytes: number | null): PhasePlan["dataLimit"] {
  type NetworkNavigator = Navigator & {
    connection?: { saveData?: boolean; type?: string };
  };
  const connection = (globalThis.navigator as NetworkNavigator | undefined)?.connection;
  const conservative = connection?.saveData === true || connection?.type === "cellular";
  return {
    maxBytes:
      conservative && maxBytes !== null ? Math.min(maxBytes, 250_000_000) : maxBytes,
    reached: false,
  };
}

function origin(url: string): string {
  return new URL(url).origin;
}

export async function probeOrigins(
  config: NormalizedSpeedTestConfig,
  selection: NormalizedTestSelectionConfig,
  idleRttMs: number,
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
  const timeoutMs = Math.min(3000, Math.max(1000, Math.ceil(4 * idleRttMs)));
  const blocked = new Map<string, string>();
  await Promise.all(
    [...targets].map(async ([key, url]) => {
      const probe = await probeReachability(
        url,
        checkLatency && key === latencyOrigin
          ? latency
          : { ...latency, method: "HEAD", timeoutMs },
        signal,
      );
      if (!probe.reachable) blocked.set(key, probe.reason ?? "no response");
    }),
  );
  // On networks that only allow 443, the dedicated probe port can be
  // blocked alongside the extra data ports. Keep the single-URL gate.
  const multiple = selection.phases.some(
    (phase) => phase !== "idle-latency" && config.targets[phase].length > 1,
  );
  if (checkLatency && blocked.has(latencyOrigin) && !multiple) {
    throw unreachable(config.targets.latency, blocked.get(latencyOrigin));
  }
  return blocked;
}

export function planPhases(
  config: NormalizedSpeedTestConfig,
  diagnostics: SpeedTestDiagnostics,
  idleRttMs: number,
  blocked: Map<string, string>,
): Record<ThroughputPhase, PhasePlan> {
  function plan(phase: ThroughputPhase): PhasePlan {
    const advertised = diagnostics.testSelection.phases.includes(phase)
      ? config.targets[phase]
      : [];
    const urls = advertised.filter((url) => !blocked.has(origin(url)));
    const reachable = new Set(urls.map(origin)).size;
    const count =
      reachable === 0
        ? 0
        : (config.test[phase].workers ??
          Math.min(maxWorkers, Math.max(minimumDefaultWorkers, reachable)));
    const workerTargets = Array.from(
      { length: count },
      (_, index) => urls[index % urls.length]!,
    );
    diagnostics.workersRequested[phase] = count;
    diagnostics.origins[phase] = {
      advertised: new Set(advertised.map(origin)).size,
      reachable,
      used: 0,
    };
    return {
      workerTargets,
      origins: diagnostics.origins[phase],
      idleRttMs,
      latencyTarget: blocked.has(origin(config.targets.latency))
        ? (urls[0] ?? config.targets.latency)
        : config.targets.latency,
      dataLimit: diagnostics.dataLimit[phase],
      bytesReported: 0,
    };
  }
  const plans = { download: plan("download"), upload: plan("upload") };
  diagnostics.restricted = Object.values(diagnostics.origins).some(
    ({ reachable, advertised }) => reachable < advertised,
  );
  for (const phase of diagnostics.testSelection.phases) {
    if (phase === "idle-latency") continue;
    if (!plans[phase].workerTargets.length) {
      const target = config.targets[phase][0]!;
      throw unreachable(target, blocked.get(origin(target)));
    }
  }
  return plans;
}

function unreachable(target: string, reason: string | undefined): SpeedTestError {
  return {
    code: "target-unreachable",
    message: `Couldn't reach the test server at ${target} (${reason}). Check that the URL is correct, the server is running, and that it allows requests from this page (CORS).`,
    recoverable: true,
  };
}
