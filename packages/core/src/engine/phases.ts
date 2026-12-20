import type { NormalizedSamplingConfig, NormalizedSpeedTestConfig } from "../config";
import { LatencyCollector } from "../latency/latencyProbe";
import type {
  LatencyResult,
  LatencySample,
  SpeedSample,
  SpeedTestError,
  SpeedWindow,
  ThroughputPhase,
  ThroughputResult,
} from "../results/resultTypes";
import { MeasurementRun } from "../sampling/measurementRun";
import { abortableDelay } from "../shared/abortSignals";
import { createWorker } from "../workers/createWorker";
import { WorkerPool } from "../workers/workerPool";
import type { WorkerEvent } from "../workers/workerProtocol";
import { nowMs } from "./lifecycle";
import type { PhasePlan } from "./phaseTargets";

export interface ThroughputPhaseResult {
  throughput: ThroughputResult;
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

export async function runWorkerPhase(options: {
  phase: ThroughputPhase;
  config: NormalizedSpeedTestConfig;
  runId: string;
  plan: PhasePlan;
  uploadTransport: "fetch-stream" | "xhr-chunked";
  loadedLatency: boolean;
  signal: AbortSignal;
  emit: PhaseEventSink;
}): Promise<ThroughputPhaseResult> {
  const { plan } = options;
  const { workerTargets, dataLimit } = plan;
  // Wake the sampler on the first report over budget, without aborting the run.
  const limitReached = new AbortController();
  const waitSignal = AbortSignal.any([options.signal, limitReached.signal]);
  const sampling = options.config.test.sampling;
  const run = new MeasurementRun(
    options.phase,
    sampling,
    options.config.result.includeRawSamples,
    nowMs,
  );
  const latency = new LatencyCollector(options.emit.latency);
  const throughputErrors: Error[] = [];
  const workers = new WorkerPool((event) => {
    handleWorkerEvent(event, "throughput");
  });
  const loadedLatency = new WorkerPool((event) => {
    handleWorkerEvent(event, "latency");
  });

  function handleWorkerEvent(
    event: WorkerEvent,
    source: "throughput" | "latency",
  ): void {
    if (event.type === "ready" && source === "throughput") {
      readyThroughputWorkers += 1;
    }
    if (event.type === "protocol" && source === "throughput") {
      workerProtocol ??= event.protocol;
    }
    if (event.type === "bytes" && event.phase === options.phase) {
      run.record(event);
      totalBytesObserved += event.bytes;
      plan.bytesReported += event.bytes;
      if (dataLimit.maxBytes !== null && plan.bytesReported >= dataLimit.maxBytes) {
        dataLimit.reached = true;
        limitReached.abort();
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
      throughputErrors.push(new Error(`${event.workerId}: ${event.error.message}`));
    }
  }

  const throughputConfig = options.config.test[options.phase];
  const reportIntervalMs = Math.min(
    25,
    Math.max(8, Math.floor(sampling.intervalMs / 4)),
  );
  let sampleCount = 0;
  let workersStarted = 0;
  let readyThroughputWorkers = 0;
  let workerProtocol: string | null = null;
  // Cumulative bytes seen across the whole phase. The unreachable/hung-connection
  // guards key off this, never off a single sample — so a stream that transfers,
  // dips to a 0 window, then resumes is never mistaken for a dead connection.
  let totalBytesObserved = 0;
  // Allow for handshake and slow start on long paths. A disabled watchdog
  // still leaves the zero-transfer check at the end of the phase.
  const firstByteTimeoutMs =
    throughputConfig.firstByteTimeoutMs === 0
      ? 0
      : Math.max(
          throughputConfig.firstByteTimeoutMs,
          Math.ceil(20 * options.plan.idleRttMs),
        );
  const allWorkersFailed = (): boolean =>
    throughputErrors.length >= workerTargets.length;
  let thrown: unknown = null;
  try {
    const used = new Set<string>();
    for (const [worker, target] of workerTargets.entries()) {
      if (dataLimit.reached) break;
      const workerId = `${options.phase}-${worker}`;
      const handle = await createWorker(
        options.phase === "download"
          ? "fetch-stream-download"
          : options.uploadTransport === "fetch-stream"
            ? "fetch-stream-upload"
            : "xhr-chunked-upload",
        workerId,
      );
      workers.start(
        workerId,
        handle.worker,
        options.phase === "download"
          ? {
              type: "start-download",
              job: {
                workerId,
                target,
                runId: options.runId,
                reportIntervalMs,
              },
            }
          : {
              type: "start-upload",
              job: {
                workerId,
                target,
                runId: options.runId,
                chunkSizeBytes:
                  options.uploadTransport === "fetch-stream"
                    ? options.config.test.upload.streamChunkSizeBytes
                    : options.config.test.upload.fallbackChunkSizeBytes,
                reportIntervalMs,
              },
            },
        handle.fallback,
      );
      used.add(new URL(target).origin);
      plan.origins.used = used.size;
    }

    if (
      !dataLimit.reached &&
      options.loadedLatency &&
      options.config.test.latency.enabled
    ) {
      const workerId = `${options.phase}-latency`;
      const handle = await createWorker("loaded-latency", workerId);
      loadedLatency.start(
        workerId,
        handle.worker,
        {
          type: "start-loaded-latency",
          job: {
            workerId,
            target: plan.latencyTarget,
            phase: options.phase,
            intervalMs: options.config.test.latency.loadedIntervalMs,
            timeoutMs: options.config.test.latency.timeoutMs,
            method: options.config.test.latency.method,
          },
        },
        handle.fallback,
      );
    }

    const phaseStarted = nowMs();
    let sampleAnchor = phaseStarted;
    run.resetClock(sampleAnchor);
    while (!options.signal.aborted && sampleCount < run.totalSamples) {
      const targetAt = sampleAnchor + (sampleCount + 1) * sampling.intervalMs;
      const waitMs = Math.max(0, targetAt - nowMs());
      try {
        await abortableDelay(waitMs, waitSignal);
      } catch (error) {
        if (!dataLimit.reached) throw error;
      }
      const sampledAt = nowMs();
      const maxDurationReached =
        throughputConfig.maxDurationMs !== null &&
        sampledAt - phaseStarted >= throughputConfig.maxDurationMs;
      if (totalBytesObserved === 0 && firstByteTimeoutMs > 0) {
        if (sampledAt - phaseStarted >= firstByteTimeoutMs) {
          throw new Error(
            `No ${options.phase} data arrived within ${firstByteTimeoutMs} ms; the endpoint looks unreachable or isn't serving test data.`,
          );
        }
        if (allWorkersFailed() || maxDurationReached) {
          break;
        }
        // Keep the clock anchored to transfer start so TLS/HTTP handshake wait
        // does not consume warmup windows on high-RTT links.
        sampleAnchor = sampledAt;
        run.resetClock(sampleAnchor);
        continue;
      }
      const sample = run.sample(sampledAt);
      sampleCount += 1;
      options.emit.sample(sample);
      if (dataLimit.reached || allWorkersFailed() || maxDurationReached) {
        break;
      }
    }
  } catch (error) {
    thrown = error;
  } finally {
    workersStarted = readyThroughputWorkers;
    workers.stop("phase complete");
    loadedLatency.stop("phase complete");
  }

  if (options.signal.aborted) {
    throw new PartialThroughputPhaseError(
      "Run aborted",
      buildThroughputPhaseResult({
        phase: options.phase,
        run,
        latency,
        workersStarted,
        throughputErrors,
        loadedLatency: options.loadedLatency && options.config.test.latency.enabled,
        httpProtocol: workerProtocol ?? pageProtocol(workerTargets[0]!),
      }),
    );
  }
  if (thrown) {
    throw thrown;
  }
  // Checked after the loop so no exit path, including maxDurationMs, can turn a
  // phase where every worker failed into a success.
  if (allWorkersFailed()) {
    throw throughputErrors[0] ?? new Error(`${options.phase} workers failed`);
  }
  // Backstop for when the phase completes its samples before the first-byte
  // watchdog could fire (e.g. a very short run): zero cumulative bytes means the
  // server never sent anything, which is a failure, not a real 0 Mbps result.
  if (totalBytesObserved === 0) {
    throw new Error(
      `The ${options.phase} phase transferred no data; the endpoint looks unreachable or isn't serving test data.`,
    );
  }

  const result = buildThroughputPhaseResult({
    phase: options.phase,
    run,
    latency,
    workersStarted,
    throughputErrors,
    loadedLatency: options.loadedLatency && options.config.test.latency.enabled,
    httpProtocol: workerProtocol ?? pageProtocol(workerTargets[0]!),
  });
  if (!result.throughput.windows?.some((window) => !window.warmup)) {
    throw new Error(
      dataLimit.reached
        ? `The ${options.phase} phase reached maxBytes (${dataLimit.maxBytes}) before a measured window completed. Raise maxBytes or shorten the sampling settings.`
        : noMeasuredWindowMessage(
            options.phase,
            throughputConfig.maxDurationMs,
            sampling,
          ),
    );
  }
  for (const window of result.throughput.windows) {
    options.emit.window(window);
  }

  return result;
}

function buildThroughputPhaseResult(input: {
  phase: ThroughputPhase;
  run: MeasurementRun;
  latency: LatencyCollector;
  workersStarted: number;
  throughputErrors: Error[];
  loadedLatency: boolean;
  httpProtocol: string | null;
}): ThroughputPhaseResult {
  const { throughput } = input.run.finish();
  return {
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

function noMeasuredWindowMessage(
  phase: ThroughputPhase,
  maxDurationMs: number | null,
  sampling: NormalizedSamplingConfig,
): string {
  const firstMeasuredWindowMs =
    (sampling.warmupWindowCount + 1) * sampling.samplesPerWindow * sampling.intervalMs;
  return (
    `The ${phase} phase ended before a measured window completed. ` +
    `maxDurationMs is ${maxDurationMs} ms, but the sampling settings need about ` +
    `${firstMeasuredWindowMs} ms to finish the first measured window ` +
    `((warmupWindowCount + 1) × samplesPerWindow × intervalMs). ` +
    `Raise maxDurationMs or shorten the sampling settings.`
  );
}

/**
 * The protocol of the page's latest finished request to `target`'s origin, such
 * as the reachability probe. Used when no worker request finished during the
 * phase (a download file larger than the phase transfers); the page and its
 * workers share one connection pool per origin.
 */
function pageProtocol(target: string): string | null {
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
