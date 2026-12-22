import { addsNoQueue } from "../results/bufferbloat";
import type { SpeedTestDiagnostics, ThroughputPhase } from "../results/resultTypes";
import { variationShows } from "../sampling/variation";
import { createPreloadedWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import type { WorkerPhaseOptions } from "./phases";
import { httpSockets } from "./phaseTargets";

/**
 * Whether a phase probes latency: it's selected, and its planned workers leave a
 * socket for it. An explicit count may take all six of an HTTP/1.1 origin's; a
 * probe would then wait in the browser, which says nothing about the line.
 */
export function canProbe(
  { connections, testSelection }: SpeedTestDiagnostics,
  phase: ThroughputPhase,
  latencyTarget: string,
): boolean {
  const { origin } = new URL(latencyTarget);
  const plan = connections[phase].find((candidate) => candidate.origin === origin);
  const full = plan?.protocol === "http/1.1" && plan.connections >= httpSockets;
  return testSelection.loadedLatency[phase] && !full;
}

/** Probes latency beside a throughput phase until its pool stops. */
export async function startLoadedLatency(
  { phase, latencyTarget, config }: WorkerPhaseOptions,
  pool: WorkerPool,
): Promise<void> {
  const { loadedIntervalMs, timeoutMs, method } = config.test.latency;
  const workerId = `${phase}-latency`;
  const handle = await createPreloadedWorker("loaded-latency", workerId);
  pool.start(
    workerId,
    handle.worker,
    {
      type: "start-loaded-latency",
      job: {
        workerId,
        target: latencyTarget,
        phase,
        intervalMs: loadedIntervalMs,
        timeoutMs,
        method,
      },
    },
    handle.fallback,
  );
}

/** What a phase's own bins and its latency under load can say about the line. */
export function lineEvidence(
  { phase, idleRttMs, extendDeadline = -Infinity }: WorkerPhaseOptions,
  loadedMs: number | null,
) {
  // Without an idle RTT (no extension deadline then), slow start on a long path
  // can't be told from a change.
  const measurable = extendDeadline > -Infinity && variationShows(phase, idleRttMs);
  // An upload held back by loss says nothing about the line.
  const lossLimited =
    phase === "upload" && loadedMs !== null && addsNoQueue(idleRttMs, loadedMs);
  return {
    shows: measurable && !lossLimited,
    queueMs: loadedMs === null ? 0 : loadedMs - idleRttMs,
    idleRttMs,
  };
}
