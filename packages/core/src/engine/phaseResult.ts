import type { LatencyCollector } from "../latency/latencyProbe";
import type {
  LatencyResult,
  SpeedTestDiagnostics,
  SpeedTestError,
  StopReason,
  ThroughputPhase,
  ThroughputResult,
  UnmeasuredReason,
} from "../results/resultTypes";
import type { MeasurementRun } from "../sampling/measurementRun";
import { BLOCK_BYTES } from "../sampling/variation";
import { nowMs } from "./lifecycle";
import type { WorkerStartup } from "./workerStartup";

export interface ThroughputPhaseResult {
  /** Only a rough guide when `unmeasured` is set; {@link measuredThroughput} leaves it out. */
  throughput: ThroughputResult;
  /** The phase transferred data, but its rate isn't reliable enough to report. */
  unmeasured?: UnmeasuredReason | null;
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
  /** Where the bins that show a changing line start, warmup included. */
  lineFromMs?: number | undefined;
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

/** The value a phase reports: none when it couldn't be measured reliably. */
export function measuredThroughput(
  result: ThroughputPhaseResult | null,
): ThroughputResult | null {
  return result && !result.unmeasured ? result.throughput : null;
}

/** Fails a run that measured no direction, for its last phase's reason. */
export function unmeasuredError(
  phase: ThroughputPhase,
  { unmeasured, countingFallback }: ThroughputPhaseResult,
): Error {
  return new Error(
    `Couldn't measure your ${phase} speed reliably on this connection.`,
    {
      cause:
        unmeasured === "too-little-data"
          ? `Too little data for a reliable ${phase} rate: the server counted under ${BLOCK_BYTES} bytes in all, or next to nothing arrived after warmup.`
          : `${
              countingFallback
                ? `The server's counts of the ${phase} stopped (${countingFallback.reason})`
                : `The server didn't answer enough ${phase} requests to count them`
            }, and browser counts read high on a line this slow.`,
    },
  );
}

export function buildThroughputPhaseResult(input: {
  phase: ThroughputPhase;
  run: MeasurementRun;
  unmeasured?: UnmeasuredReason | null | undefined;
  budgetReached?: boolean;
  dataLimit?: SpeedTestDiagnostics["dataLimit"][ThroughputPhase];
  latency: LatencyCollector;
  startup: WorkerStartup;
  workersStarted: number;
  throughputErrors: Error[];
  loadedLatency: boolean;
  httpProtocol: string | null;
}): ThroughputPhaseResult {
  const { throughput, measuredFromWarmup, stalled, stopReason, counting, ...line } =
    input.run.finish(input.budgetReached);
  const measuredFromMs = throughput.windows?.find((w) => !w.warmup)?.startedAtMs;
  input.startup.finish(measuredFromMs, nowMs(), input.throughputErrors);
  if (input.dataLimit && measuredFromWarmup) input.dataLimit.measuredFromWarmup = true;
  const unmeasured = stalled ? "too-little-data" : (input.unmeasured ?? null);
  return {
    unmeasured,
    stopReason,
    counting,
    // Counts too poor to report say nothing about the line.
    changing: line.changing && !unmeasured,
    lineFromMs: line.lineFromMs,
    extended: input.run.extendedAt !== null,
    declined: input.run.declined,
    workersStarted: input.workersStarted,
    httpProtocol: input.httpProtocol,
    loadedLatency: input.loadedLatency ? input.latency.aggregate(measuredFromMs) : null,
    throughput,
    workerErrors: input.throughputErrors.map((error) => ({
      code: input.phase === "download" ? "download-failed" : "upload-failed",
      message: `${input.phase} worker failed: ${error.message}`,
      phase: input.phase,
      recoverable: true,
    })),
  };
}
