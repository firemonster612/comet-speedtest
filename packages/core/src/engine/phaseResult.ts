import type { LatencyCollector } from "../latency/latencyProbe";
import type {
  LatencyResult,
  SpeedTestDiagnostics,
  SpeedTestError,
  StopReason,
  ThroughputPhase,
  ThroughputResult,
} from "../results/resultTypes";
import type { MeasurementRun } from "../sampling/measurementRun";
import { nowMs } from "./lifecycle";
import type { WorkerStartup } from "./workerStartup";

export interface ThroughputPhaseResult {
  throughput: ThroughputResult;
  stopReason?: StopReason | null;
  counting?: "client" | "server";
  receiptsStartMs?: number | null;
  countingFallback?: SpeedTestDiagnostics["uploadCountingFallback"];
  /** Download receipts' retransmitted share after warmup, when they report it. */
  retransmitRate?: number | null;
  loadedLatency: LatencyResult | null;
  workersStarted: number;
  workerErrors: SpeedTestError[];
  /** HTTP protocol the phase's requests used, when known. */
  httpProtocol?: string | null;
  /** The phase ran past its normal end because the rate changed slowly. */
  extended?: boolean;
  /** The line's rate changed slowly during the phase, or during the one before. */
  changing?: boolean;
  /** The download fell since warmup and reports its latest level. */
  declined?: boolean;
}

export class PartialThroughputPhaseError extends Error {
  readonly partialPhaseResult: ThroughputPhaseResult;

  constructor(message: string, partialPhaseResult: ThroughputPhaseResult) {
    super(message);
    this.name = "PartialThroughputPhaseError";
    this.partialPhaseResult = partialPhaseResult;
  }
}

export function buildThroughputPhaseResult(input: {
  phase: ThroughputPhase;
  run: MeasurementRun;
  budgetReached?: boolean;
  dataLimit?: SpeedTestDiagnostics["dataLimit"][ThroughputPhase];
  latency: LatencyCollector;
  startup: WorkerStartup;
  workersStarted: number;
  throughputErrors: Error[];
  loadedLatency: boolean;
  httpProtocol: string | null;
}): ThroughputPhaseResult {
  const { throughput, measuredFromWarmup, stopReason, changing, counting } =
    input.run.finish(input.budgetReached);
  input.startup.finish(
    throughput.windows?.find((w) => !w.warmup)?.startedAtMs,
    nowMs(),
    input.throughputErrors,
  );
  if (input.dataLimit && measuredFromWarmup) input.dataLimit.measuredFromWarmup = true;
  return {
    stopReason,
    counting,
    changing,
    extended: input.run.extendedAt !== null,
    declined: input.run.declined,
    workersStarted: input.workersStarted,
    httpProtocol: input.httpProtocol,
    loadedLatency: input.loadedLatency ? input.latency.aggregate() : null,
    throughput,
    workerErrors: input.throughputErrors.map((error) => ({
      code: input.phase === "download" ? "download-failed" : "upload-failed",
      message: `${input.phase} worker failed: ${error.message}`,
      phase: input.phase,
      recoverable: true,
    })),
  };
}
