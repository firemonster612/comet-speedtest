import type { NormalizedSpeedTestConfig } from "../config";
import { absolutePhaseLimitMs, automaticByteFloor } from "../config/defaults";
import { LatencyCollector } from "../latency/latencyProbe";
import type {
  LatencyResult,
  LatencySample,
  SpeedSample,
  SpeedTestDiagnostics,
  SpeedWindow,
  ThroughputPhase,
  UploadMethod,
} from "../results/resultTypes";
import { MeasurementRun } from "../sampling/measurementRun";
import { samplingForPath } from "../sampling/steadyState";
import { holdbackSpanMs } from "../sampling/windows";
import { abortableDelay, composeAbortSignal } from "../shared/abortSignals";
import { WorkerPool } from "../workers/workerPool";
import type { WorkerEvent } from "../workers/workerProtocol";
import { LossReceipts } from "./downloadLoss";
import { downloadWave } from "./downloadWave";
import { nowMs } from "./lifecycle";
import { lineEvidence, startLoadedLatency } from "./loadedLatency";
import {
  buildThroughputPhaseResult,
  measuredThroughput,
  PartialThroughputPhaseError,
  type ThroughputPhaseResult,
} from "./phaseResult";
import { countOrigins, pageProtocol } from "./phaseTargets";
import { SHORT_PATH_MS } from "./proxyRule";
import { Receipts, withTestId } from "./receipts";
import { startWorkers } from "./throughputWorkers";
import { WorkerStartup } from "./workerStartup";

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
  /** The phase before this one saw the line's rate change slowly. */
  lineChanging?: boolean;
  budgetDeadline?: number;
  /** How long a phase whose rate changes slowly may run past its normal end. */
  extendDeadline?: number;
  uploadTransport: "fetch-stream" | "xhr-chunked";
  /** XHR uploads send POST unless the engine's PUT check passed. */
  uploadMethod?: UploadMethod;
  /** Shared by both attempts of a streaming upload that falls back to XHR. */
  progress: {
    proxy?: SpeedTestDiagnostics["proxy"];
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
  const endpoint = options.config.targets[`${options.phase}Receipts`];
  const sampling = samplingForPath(options.config.test.sampling, options.idleRttMs);
  const run = new MeasurementRun(
    options.phase,
    sampling,
    options.config.result.includeRawSamples,
    nowMs,
    holdbackSpanMs(options.idleRttMs),
    options.phase === "download" ? 0 : undefined,
  );
  // Server counting is used only where the proxy guard can verify it; an
  // unmeasured idle RTT cannot be verified (docs/library/core.md, Counting).
  // The median decides: jitter drags the minimum of a 45 ms path below 36 ms.
  const minimum = progress.proxy?.browserMinRttMs;
  const shortPath =
    options.phase === "download" &&
    (minimum == null || options.idleRttMs < SHORT_PATH_MS);
  const receipts =
    endpoint && !shortPath
      ? new Receipts(
          run,
          options.phase,
          withTestId(endpoint, options.runId),
          sampling.warmupMs,
          progress.startedAt,
          progress.proxy,
          workerTargets.length,
        )
      : null;
  const loss =
    endpoint && shortPath && minimum != null
      ? new LossReceipts(withTestId(endpoint, options.runId))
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
  const wave = downloadWave(options, sampling.intervalMs);
  let started = wave?.first ?? workerTargets.length;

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
    if (event.type === "response") receipts?.responded();
    if (event.type === "uploaded")
      run.uploads.answered(event.workerId, nowMs(), event.bytes);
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
        if (receipts) void receipts.poll(wait.signal, options.idleRttMs);
        if (loss) void loss.poll(wait.signal, sampling.warmupMs);
      }
      run.record({ workerId: event.workerId, bytes: event.bytes, at });
      wave?.record(at, event.bytes);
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
  let loadedMs: number | null = null;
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
  const allWorkersFailed = (): boolean => throughputErrors.length >= started;
  let thrown: unknown = null;
  try {
    await startWorkers(options, workers, startup, 0, started);

    if (
      !dataLimit.reached &&
      options.loadedLatency &&
      options.config.test.latency.enabled
    ) {
      await startLoadedLatency(options, loadedLatency);
    }

    // Retries share the phase deadlines and the whole-test budget.
    const ceiling =
      progress.startedAt +
      Math.min(absolutePhaseLimitMs, throughputConfig.maxDurationMs ?? Infinity);
    const { shows } = lineEvidence(options, null);
    const told = options.lineChanging ?? false;
    const extensionDeadline = Math.min(
      options.extendDeadline ?? -Infinity,
      progress.startedAt + (throughputConfig.maxDurationMs ?? Infinity),
    );
    const deadline = () =>
      run.extendedAt === null
        ? Math.min(ceiling, (progress.firstByteAt ?? Infinity) + sampling.capMs)
        : extensionDeadline;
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
      // Once a change has made the phase run on, a median that dips again
      // doesn't take back that the queue was full.
      const { medianMs } = latency.aggregate();
      if (run.extendedAt === null || (medianMs ?? 0) > (loadedMs ?? 0))
        loadedMs = medianMs;
      run.line = { told, ...lineEvidence(options, loadedMs) };
      budgetReached = sampledAt >= budgetDeadline && budgetDeadline < deadline();
      let maxDurationReached = budgetReached || sampledAt >= deadline();
      if (
        firstByteAt !== undefined &&
        maxDurationReached &&
        !dataLimit.reached &&
        // Only a line whose variation can show runs past the phase's normal end, or
        // an upload too slow to carry enough by then.
        (shows || told || run.thinUpload) &&
        sampledAt < extensionDeadline &&
        run.extend(sampledAt)
      ) {
        budgetDeadline = extensionDeadline;
        budgetReached = maxDurationReached = false;
      }
      if (run.settled) maxDurationReached = true;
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
      const more = wave?.more(sampledAt) ?? 0;
      if (more > 0 && !maxDurationReached) {
        await startWorkers(options, workers, startup, started, started + more);
        started += more;
      }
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
  if (receipts && !thrown) await receipts.confirm(options.signal, options.idleRttMs);

  const finish = () => {
    const result = buildThroughputPhaseResult({
      phase: options.phase,
      run,
      latency,
      startup,
      workersStarted: readyThroughputWorkers,
      throughputErrors,
      loadedLatency: options.loadedLatency && options.config.test.latency.enabled,
      httpProtocol: workerProtocol ?? pageProtocol(workerTargets[0]!),
      unmeasured: receipts ? receipts.unmeasured(dataLimit.reached) : run.unanswered,
      dataLimit,
      budgetReached,
    });
    if (receipts) receipts.annotate(result, progress.startedAt);
    else if (options.phase === "download") {
      result.countingFallback = {
        reason: shortPath ? "short-path" : "no-receipts",
        atMs: 0,
      };
      if (loss) result.retransmitRate = loss.rate(minimum);
    }
    return result;
  };
  if (options.signal.aborted) {
    throw new PartialThroughputPhaseError("Run aborted", finish());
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
  // Judged last: a failed transfer keeps its own error, and a failed stream its
  // XHR retry.
  const result = finish();
  measuredThroughput(result)?.windows?.forEach((window) => options.emit.window(window));

  return result;
}
