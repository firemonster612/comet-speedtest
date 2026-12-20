import type { NormalizedSpeedTestConfig } from "../config";
import { absolutePhaseLimitMs, automaticByteFloor } from "../config/defaults";
import { LatencyCollector } from "../latency/latencyProbe";
import type {
  CountingFallback,
  LatencyResult,
  LatencySample,
  SpeedSample,
  SpeedTestDiagnostics,
  SpeedTestError,
  SpeedWindow,
  StopReason,
  ThroughputPhase,
  ThroughputResult,
} from "../results/resultTypes";
import { MeasurementRun } from "../sampling/measurementRun";
import { samplingForPath } from "../sampling/steadyState";
import { abortableDelay, composeAbortSignal } from "../shared/abortSignals";
import { createPreloadedWorker } from "../workers/createWorker";
import { WorkerPool } from "../workers/workerPool";
import type { WorkerEvent } from "../workers/workerProtocol";
import { nowMs } from "./lifecycle";
import { countOrigins, pageProtocol } from "./phaseTargets";
import { Receipts, withTestId } from "./receipts";
import { startWorkers } from "./throughputWorkers";
import { WorkerStartup } from "./workerStartup";

export interface ThroughputPhaseResult {
  throughput: ThroughputResult;
  stopReason?: StopReason | null;
  counting?: "client" | "server";
  receiptsStartMs?: number | null;
  countingFallback?: CountingFallback | null;
  loadedLatency: LatencyResult | null;
  workersStarted: number;
  workerErrors: SpeedTestError[];
  /** HTTP protocol the phase's requests used, when known. */
  httpProtocol?: string | null;
}

export class PartialThroughputPhaseError extends Error {
  readonly partialPhaseResult: ThroughputPhaseResult;

  constructor(message: string, partialPhaseResult: ThroughputPhaseResult) {
    super(message);
    this.name = "PartialThroughputPhaseError";
    this.partialPhaseResult = partialPhaseResult;
  }
}

export interface PhaseEventSink {
  sample: (sample: SpeedSample) => void;
  window: (window: SpeedWindow) => void;
  latency: (sample: LatencySample) => void;
}

/**
 * Stands in for the network: the engine takes idle latency and every throughput
 * phase from the adapter and skips the reachability probe.
 */
export interface DeterministicPhaseAdapter {
  runIdleLatency(options: IdleLatencyOptions): Promise<LatencyResult>;
  runPhase(options: PhaseOptions): Promise<ThroughputPhaseResult>;
}

export interface IdleLatencyOptions {
  config: NormalizedSpeedTestConfig;
  signal: AbortSignal;
  emit: (sample: LatencySample) => void;
}

export interface PhaseOptions {
  workerTargets: string[];
  phase: ThroughputPhase;
  config: NormalizedSpeedTestConfig;
  signal: AbortSignal;
  loadedLatency: boolean;
  emit: PhaseEventSink;
}

export interface WorkerPhaseOptions extends PhaseOptions {
  runId: string;
  latencyTarget: string;
  idleRttMs: number;
  budgetDeadline?: number;
  uploadTransport: "fetch-stream" | "xhr-chunked";
  /** Shared by both attempts of a streaming upload that falls back to XHR. */
  progress: {
    workers: SpeedTestDiagnostics["workers"][ThroughputPhase];
    origins: SpeedTestDiagnostics["origins"][ThroughputPhase];
    dataLimit: SpeedTestDiagnostics["dataLimit"][ThroughputPhase];
    startedAt: number;
    firstByteAt?: number;
    bytesReported: number;
  };
}

export async function runWorkerPhase(
  options: WorkerPhaseOptions,
): Promise<ThroughputPhaseResult> {
  const { workerTargets, progress } = options;
  let budgetDeadline = Infinity;
  let budgetReached = false;
  const { dataLimit } = progress;
  const wait = composeAbortSignal({ signal: options.signal });
  const { downloadReceipts, uploadReceipts } = options.config.targets;
  const endpoint = options.phase === "download" ? downloadReceipts : uploadReceipts;
  const sampling = samplingForPath(options.config.test.sampling, options.idleRttMs);
  const holdbackSpanMs = holdbackSpan(options.idleRttMs);
  const run = new MeasurementRun(
    options.phase,
    sampling,
    options.config.result.includeRawSamples,
    nowMs,
    holdbackSpanMs,
    // Download receipts include SACKed data, so nothing is held back.
    options.phase === "download" ? 0 : holdbackSpanMs,
  );
  const receipts = endpoint
    ? new Receipts(run, options.phase, sampling.warmupMs, progress.startedAt)
    : null;
  const latency = new LatencyCollector(options.emit.latency);
  const throughputErrors: Error[] = [];
  const workers = new WorkerPool((event) => {
    handleWorkerEvent(event, "throughput");
  });
  const startup = new WorkerStartup(
    progress.workers,
    run,
    options.phase,
    options.idleRttMs,
  );
  const loadedLatency = new WorkerPool((event) => {
    handleWorkerEvent(event, "latency");
  });

  function handleWorkerEvent(
    event: WorkerEvent,
    source: "throughput" | "latency",
  ): void {
    if (event.type === "ready" && source === "throughput") {
      startup.dispatch(event.workerId, nowMs());
      firstRequestAt ??= nowMs();
      readyThroughputWorkers += 1;
    }
    if (event.type === "protocol" && source === "throughput") {
      workerProtocol ??= event.protocol;
    }
    if (event.type === "bytes" && event.phase === options.phase) {
      // Each worker has its own time origin. Timestamp arrivals on the main clock.
      const at = nowMs();
      if (event.bytes > 0) startup.payload(event.workerId, at);
      if (firstByteAt === undefined && event.bytes > 0) {
        // Earlier phases cannot consume this request's first-byte allowance.
        budgetDeadline = Math.max(
          options.budgetDeadline ?? Infinity,
          (firstRequestAt ?? at) + firstByteTimeoutMs,
        );
        firstByteAt = at;
        progress.firstByteAt ??= firstByteAt;
        run.resetClock(firstByteAt);
        if (endpoint && receipts) {
          void receipts.poll(
            withTestId(endpoint, options.runId),
            wait.signal,
            options.idleRttMs,
          );
        }
      }
      run.record({ workerId: event.workerId, bytes: event.bytes, at });
      progress.bytesReported += event.bytes;
      // Fast links can reach the initial limit before the first sampler tick.
      if (dataLimit.maxBytes !== null && progress.bytesReported >= dataLimit.maxBytes) {
        checkLimit(at);
      }
    }
    if (event.type === "latency" && event.phase === options.phase) {
      const endedAtMs = nowMs();
      latency.record({
        phase: event.phase,
        startedAtMs: Math.max(0, endedAtMs - event.latencyMs),
        endedAtMs,
        latencyMs: event.latencyMs,
        ok: event.ok,
      });
    }
    if (event.type === "error" && source === "throughput") {
      startup.failed(event.workerId);
      workers.drop(event.workerId);
      throughputErrors.push(new Error(`${event.workerId}: ${event.error.message}`));
    }
  }

  const throughputConfig = options.config.test[options.phase];
  let scaling =
    throughputConfig.maxBytes === undefined &&
    (dataLimit.maxBytes ?? 0) >= automaticByteFloor &&
    sampling.warmupMs > 0 &&
    (progress.firstByteAt === undefined ||
      nowMs() - progress.firstByteAt < sampling.warmupMs);
  function checkLimit(at: number) {
    if (scaling && progress.firstByteAt !== undefined) {
      // Count all client bytes, including any previous attempt, against one cap.
      const elapsed = at - progress.firstByteAt;
      const sixSeconds = Math.ceil(
        (progress.bytesReported * 6000) / Math.max(1, elapsed),
      );
      dataLimit.maxBytes = Math.min(
        throughputConfig.autoMaxBytes,
        Math.max(automaticByteFloor, sixSeconds),
      );
      scaling = elapsed < sampling.warmupMs;
    }
    if (dataLimit.maxBytes !== null && progress.bytesReported >= dataLimit.maxBytes) {
      dataLimit.reached = true;
      wait.abort();
    }
  }

  let firstByteAt: number | undefined;
  let sampleCount = 0;
  let readyThroughputWorkers = 0;
  // Workers signal readiness when dispatching their first request. The
  // hard deadline includes setup, but worker creation cannot trip the watchdog.
  let firstRequestAt: number | undefined;
  let workerProtocol: string | null = null;
  // A retry shares the byte budget but must transfer data of its own.
  const startingBytes = progress.bytesReported;
  // Allow for handshake and slow start on long paths. A disabled watchdog
  // still leaves the zero-transfer check at the end of the phase.
  const firstByteTimeoutMs =
    throughputConfig.firstByteTimeoutMs === 0
      ? 0
      : Math.max(
          throughputConfig.firstByteTimeoutMs,
          Math.ceil(20 * options.idleRttMs),
        );
  const allWorkersFailed = (): boolean =>
    throughputErrors.length >= workerTargets.length;
  let thrown: unknown = null;
  try {
    await startWorkers(options, workers, startup, workerTargets.length);

    if (
      !dataLimit.reached &&
      options.loadedLatency &&
      options.config.test.latency.enabled
    ) {
      const workerId = `${options.phase}-latency`;
      const handle = await createPreloadedWorker("loaded-latency", workerId);
      loadedLatency.start(
        workerId,
        handle.worker,
        {
          type: "start-loaded-latency",
          job: {
            workerId,
            target: options.latencyTarget,
            phase: options.phase,
            intervalMs: options.config.test.latency.loadedIntervalMs,
            timeoutMs: options.config.test.latency.timeoutMs,
            method: options.config.test.latency.method,
          },
        },
        handle.fallback,
      );
    }

    // Retries share the phase deadlines and the whole-test budget.
    const ceiling =
      progress.startedAt +
      Math.min(absolutePhaseLimitMs, throughputConfig.maxDurationMs ?? Infinity);
    const deadline = () =>
      Math.min(ceiling, (progress.firstByteAt ?? Infinity) + sampling.capMs);
    const nextBin = () =>
      firstByteAt === undefined
        ? nowMs() + Math.min(sampling.intervalMs, sampling.capMs)
        : firstByteAt + (sampleCount + 1) * sampling.intervalMs;
    while (!options.signal.aborted) {
      const targetAt = Math.min(budgetDeadline, deadline(), nextBin());
      const waitMs = Math.max(0, Math.ceil(targetAt - nowMs()));
      try {
        await abortableDelay(waitMs, wait.signal);
      } catch (error) {
        if (!dataLimit.reached) throw error;
      }
      const sampledAt = nowMs();
      budgetReached = sampledAt >= budgetDeadline && budgetDeadline < deadline();
      const maxDurationReached = budgetReached || sampledAt >= deadline();
      if (firstByteAt === undefined) {
        if (
          firstByteTimeoutMs > 0 &&
          firstRequestAt !== undefined &&
          sampledAt - firstRequestAt >= firstByteTimeoutMs
        ) {
          throw new Error(
            `No ${options.phase} data arrived within ${firstByteTimeoutMs} ms; the endpoint looks unreachable or isn't serving test data.`,
          );
        }
        if (allWorkersFailed() || maxDurationReached) break;
        continue;
      }
      // A byte arriving during the watchdog wait starts a fresh, full bin.
      if (!dataLimit.reached && !maxDurationReached && sampledAt < nextBin()) continue;
      if (scaling && !dataLimit.reached) checkLimit(sampledAt);
      const sample = run.sample(
        sampledAt,
        receipts && !receipts.failed ? (warmup) => receipts.sample(warmup) : undefined,
        dataLimit.reached,
        maxDurationReached,
      );
      sampleCount += 1;
      if (sample) options.emit.sample(sample);
      if (run.stopReason || allWorkersFailed()) {
        break;
      }
    }
  } catch (error) {
    thrown = error;
  } finally {
    wait.abort();
    wait.dispose();
    progress.origins.used = Math.max(
      progress.origins.used,
      countOrigins(workerTargets.slice(0, progress.workers.selected)),
    );
    workers.stop("phase complete");
    loadedLatency.stop("phase complete");
  }

  const completed = {
    phase: options.phase,
    run,
    latency,
    startup,
    workersStarted: readyThroughputWorkers,
    throughputErrors,
    loadedLatency: options.loadedLatency && options.config.test.latency.enabled,
    httpProtocol: workerProtocol ?? pageProtocol(workerTargets[0]!),
  };
  if (options.signal.aborted) {
    throw new PartialThroughputPhaseError(
      "Run aborted",
      buildThroughputPhaseResult(completed),
    );
  }
  if (thrown) throw thrown;
  if (allWorkersFailed()) {
    throw throughputErrors[0] ?? new Error(`${options.phase} workers failed`);
  }
  if (progress.bytesReported === startingBytes) {
    throw new Error(
      `The ${options.phase} phase transferred no data; the endpoint looks unreachable or isn't serving test data.`,
    );
  }

  const result = buildThroughputPhaseResult({ ...completed, dataLimit, budgetReached });
  if (receipts && result.counting === "client") {
    result.countingFallback = receipts.fallback();
  }
  if (receipts?.firstReceiptAt != null) {
    result.receiptsStartMs = receipts.firstReceiptAt - progress.startedAt;
  }
  for (const window of result.throughput.windows ?? []) {
    options.emit.window(window);
  }

  return result;
}

/**
 * Receiver holdback workaround: how far each end of a rate window may move to
 * skip data that loss recovery held back from in-order counts, which lag the
 * wire for one or two round trips. Delete once every count includes SACKed
 * data, as download receipts do.
 */
function holdbackSpan(idleRttMs: number): number {
  return Math.max(500, Math.ceil(3 * idleRttMs));
}

function buildThroughputPhaseResult(input: {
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
  const { throughput, measuredFromWarmup, stopReason, counting } = input.run.finish(
    input.budgetReached,
  );
  input.startup.finish(
    throughput.windows?.find((w) => !w.warmup)?.startedAtMs,
    nowMs(),
    input.throughputErrors,
  );
  if (input.dataLimit && measuredFromWarmup) input.dataLimit.measuredFromWarmup = true;
  return {
    stopReason,
    counting,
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
