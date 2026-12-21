import {
  normalizeTestSelection,
  type NormalizedSpeedTestConfig,
  type NormalizedTestSelectionConfig,
} from "../config";
import { defaultMaxBytes } from "../config/defaults";
import { gradeBufferbloat, uploadLossLimited } from "../results/bufferbloat";
import type {
  CapabilityReport,
  LatencyResult,
  PartialResult,
  RunOutcome,
  SpeedTestDiagnostics,
  SpeedTestError,
  SpeedTestPhase,
  SpeedTestResult,
  SpeedTestRunOptions,
  ThroughputPhase,
} from "../results/resultTypes";
import { type ResolvedTransports, resolveTransports } from "../transport/registry";
import { nowMs, toSpeedTestError } from "./lifecycle";
import { PartialThroughputPhaseError, type ThroughputPhaseResult } from "./phaseResult";
import { variability } from "./variability";

// Absolute deadlines include reachability, idle probes, worker startup and retries.
export function budgetDeadlines(
  start: number,
  now: number,
  idle: number | null | undefined,
  phaseCount: number,
) {
  if (idle == null) return { download: Infinity, upload: Infinity };
  const extra =
    150 * Math.min(30, Math.max(0, idle - 50)) + 40 * Math.max(0, idle - 80);
  // Reserve 500 ms for the result UI and 50 ms for dispatch jitter.
  const remaining = Math.floor(start + 14_600 + extra - 550 - now);
  const upload = now + remaining;
  // Upload starts later and needs receipt polls. It inherits unused download time.
  const download =
    phaseCount === 2
      ? now + Math.floor((remaining - Math.max(1000, 3 * idle)) / 2)
      : upload;
  return { download, upload };
}

export function phaseProgress(
  diagnostics: SpeedTestDiagnostics,
  phase: ThroughputPhase,
  browserMinRttMs: number | null = null,
) {
  diagnostics.proxy ??= { browserMinRttMs, serverRttMs: null, detected: false };
  // Only the first phase with a successful receipt supplies the proxy observation.
  return {
    proxy: diagnostics.downloadReceiptsStartMs === null ? diagnostics.proxy : undefined,
    startedAt: nowMs(),
    workers: diagnostics.workers[phase],
    origins: diagnostics.origins[phase],
    dataLimit: diagnostics.dataLimit[phase],
    bytesReported: 0,
  };
}

function dataLimit({
  autoMaxBytes,
  maxBytes = Math.min(defaultMaxBytes(), autoMaxBytes),
}: NormalizedSpeedTestConfig["test"]["download" | "upload"]) {
  return { maxBytes, reached: false };
}

export function createRunDiagnostics(input: {
  config: NormalizedSpeedTestConfig;
  selection: NormalizedTestSelectionConfig;
  selectedThroughputPhases: readonly ThroughputPhase[];
  capabilities: CapabilityReport;
}): SpeedTestDiagnostics {
  const { config, selection, selectedThroughputPhases, capabilities } = input;
  return {
    stopReason: { download: null, upload: null },
    downloadCounting: "client",
    downloadCountingFallback: null,
    downloadReceiptsStartMs: null,
    uploadCounting: "client",
    uploadCountingFallback: null,
    uploadReceiptsStartMs: null,
    uploadMethod: null,
    uploadMethodFallback: null,
    userAgent: typeof navigator === "undefined" ? "unknown" : navigator.userAgent,
    testSelection: selection,
    requestedTransports: {
      download: selectedThroughputPhases.includes("download")
        ? config.test.download.transport
        : null,
      upload: selectedThroughputPhases.includes("upload")
        ? config.test.upload.transport
        : null,
    },
    actualTransports: {
      download: null,
      upload: null,
    },
    measurementBasis: {
      download: null,
      upload: null,
    },
    httpProtocol: {
      download: null,
      upload: null,
    },
    fallbackReasons: [],
    restricted: false,
    longPath: false,
    lossLimited: false,
    variability: { download: null, upload: null },
    origins: {
      download: { advertised: 0, reachable: 0, used: 0 },
      upload: { advertised: 0, reachable: 0, used: 0 },
    },
    dataLimit: {
      download: dataLimit(config.test.download),
      upload: dataLimit(config.test.upload),
    },
    workers: {
      download: { selected: 0, measured: 0, late: 0 },
      upload: { selected: 0, measured: 0, late: 0 },
    },
    transport: null,
    connections: { download: [], upload: [] },
    workersRequested: { download: 0, upload: 0 },
    workersStarted: {
      download: 0,
      upload: 0,
    },
    capabilityReport: capabilities,
    configSource: config.diagnostics.source,
    errors: [],
  };
}

export function buildSuccessResult(ctx: {
  runId: string;
  startedAt: string;
  configHash: string;
  idle: LatencyResult | null;
  download: ThroughputPhaseResult | null;
  upload: ThroughputPhaseResult | null;
  diagnostics: SpeedTestDiagnostics;
}): SpeedTestResult {
  ctx.diagnostics.variability = {
    download: variability(ctx.download, "download", ctx.idle),
    upload: variability(ctx.upload, "upload", ctx.idle),
  };
  const latency = {
    idle: ctx.idle,
    underDownloadLoad: ctx.download?.loadedLatency ?? null,
    underUploadLoad: ctx.upload?.loadedLatency ?? null,
  };
  ctx.diagnostics.lossLimited = uploadLossLimited(latency);
  return {
    runId: ctx.runId,
    startedAt: ctx.startedAt,
    completedAt: new Date().toISOString(),
    configHash: ctx.configHash,
    download: ctx.download?.throughput ?? null,
    upload: ctx.upload?.throughput ?? null,
    latency,
    bufferbloat: gradeBufferbloat(latency),
    diagnostics: ctx.diagnostics,
  };
}

/**
 * Assemble a failure outcome: merge any partial phase result into diagnostics,
 * build the typed {@link PartialResult} snapshot, and return `{ ok: false }`.
 */
export function buildFailureOutcome(
  error: unknown,
  ctx: {
    aborted: boolean;
    configHash: string;
    phase: SpeedTestPhase | null;
    diagnostics: SpeedTestDiagnostics;
    runId: string;
    startedAt: string;
    idle: LatencyResult | null;
    download: ThroughputPhaseResult | null;
    upload: ThroughputPhaseResult | null;
  },
): RunOutcome {
  const { diagnostics } = ctx;
  let download = ctx.download;
  let upload = ctx.upload;

  const fallbackError: SpeedTestError = {
    code: ctx.aborted ? "aborted" : errorCodeForPhase(ctx.phase),
    message: "Speed test failed.",
    recoverable: true,
  };
  if (ctx.phase) {
    fallbackError.phase = ctx.phase;
  }
  const partialPhase = readPartialPhaseResult(error);
  if (partialPhase && ctx.phase === "download" && !download) {
    download = partialPhase;
    diagnostics.workersStarted.download = partialPhase.workersStarted;
    diagnostics.httpProtocol.download = partialPhase.httpProtocol ?? null;
    diagnostics.errors.push(...partialPhase.workerErrors);
  }
  if (partialPhase && ctx.phase === "upload" && !upload) {
    upload = partialPhase;
    diagnostics.workersStarted.upload = partialPhase.workersStarted;
    diagnostics.httpProtocol.upload = partialPhase.httpProtocol ?? null;
    diagnostics.errors.push(...partialPhase.workerErrors);
  }
  const speedError = toSpeedTestError(error, fallbackError);
  const completedAt = new Date().toISOString();
  diagnostics.errors.push({
    code: speedError.code,
    message: speedError.message,
    recoverable: speedError.recoverable,
    ...(speedError.phase ? { phase: speedError.phase } : {}),
  });
  diagnostics.variability = {
    download: variability(download, "download", ctx.idle),
    upload: variability(upload, "upload", ctx.idle),
  };
  const partial: PartialResult = {
    runId: ctx.runId,
    startedAt: ctx.startedAt,
    completedAt,
    configHash: ctx.configHash,
    completedPhases: {
      idleLatency: ctx.idle,
      download: download?.throughput ?? null,
      underDownloadLoad: download?.loadedLatency ?? null,
      upload: upload?.throughput ?? null,
      underUploadLoad: upload?.loadedLatency ?? null,
    },
    diagnostics,
  };
  return { ok: false, error: speedError, partial };
}

export function resolveRunTransports(
  config: NormalizedSpeedTestConfig,
  phases: ThroughputPhase[],
  capabilities: CapabilityReport,
  fetchUploadFailure: string | null,
): ResolvedTransports {
  const transports = resolveTransports(config, capabilities, { phases });
  if (
    fetchUploadFailure === null ||
    transports.actual.upload !== "fetch-stream" ||
    !capabilities.xhrUpload
  ) {
    return transports;
  }
  return {
    ...transports,
    actual: { ...transports.actual, upload: "xhr-chunked" },
    fallbackReasons: [
      ...transports.fallbackReasons,
      `fetch upload streaming failed at runtime on an earlier run (${fetchUploadFailure}); using xhr-chunked`,
    ],
  };
}

export function applyUploadProtocol(
  config: NormalizedSpeedTestConfig,
  diagnostics: SpeedTestDiagnostics,
): void {
  if (
    diagnostics.actualTransports.upload !== "fetch-stream" ||
    !diagnostics.capabilityReport.xhrUpload ||
    !diagnostics.connections.upload.some(({ protocol }) => protocol === "http/1.1")
  )
    return;
  if (config.test.upload.transport === "fetch-stream") {
    if (!config.test.upload.allowFallback) return;
    diagnostics.fallbackReasons.push(
      "HTTP/1.1 cannot stream fetch uploads; using xhr-chunked",
    );
  }
  diagnostics.actualTransports.upload = "xhr-chunked";
  diagnostics.measurementBasis = measurementBasisFor(diagnostics.actualTransports);
}

/** Records a finished phase's stop reason, counting basis and worker results. */
export function recordPhase(
  diagnostics: SpeedTestDiagnostics,
  phase: ThroughputPhase,
  result: ThroughputPhaseResult,
): void {
  const counting = result.counting === "server" ? "server" : "client";
  const fallback = result.countingFallback ?? null;
  const startMs = result.receiptsStartMs ?? null;
  if (phase === "download") {
    diagnostics.downloadCounting = counting;
    diagnostics.downloadCountingFallback = fallback;
    diagnostics.downloadReceiptsStartMs = startMs;
  } else {
    diagnostics.uploadCounting = counting;
    diagnostics.uploadCountingFallback = fallback;
    diagnostics.uploadReceiptsStartMs = startMs;
  }
  if (counting === "server")
    diagnostics.measurementBasis[phase] = `server ${phase} receipts`;
  diagnostics.stopReason[phase] = result.stopReason ?? null;
  diagnostics.workersStarted[phase] = result.workersStarted;
  diagnostics.httpProtocol[phase] = result.httpProtocol ?? null;
  diagnostics.errors.push(...result.workerErrors);
}

export function measurementBasisFor(actualTransports: {
  download: "fetch-stream" | "xhr-chunked" | null;
  upload: "fetch-stream" | "xhr-chunked" | null;
}): Record<ThroughputPhase, string | null> {
  return {
    download: actualTransports.download ? "response stream bytes read" : null,
    upload:
      actualTransports.upload === null
        ? null
        : actualTransports.upload === "fetch-stream"
          ? "request stream chunks taken by fetch"
          : "xhr upload progress events",
  };
}

export function resolveRunSelection(
  baseSelection: NormalizedTestSelectionConfig,
  options: SpeedTestRunOptions,
): NormalizedTestSelectionConfig {
  try {
    return normalizeTestSelection(options.selection, baseSelection);
  } catch (error) {
    throw {
      code: "config-invalid",
      message: error instanceof Error ? error.message : String(error),
      recoverable: true,
      diagnostics: { selection: options.selection },
    } satisfies SpeedTestError;
  }
}

export function transportMissingError(phase: ThroughputPhase): SpeedTestError {
  return {
    code: phase === "download" ? "download-failed" : "upload-failed",
    message: `No ${phase} transport was resolved for the selected run.`,
    phase,
    recoverable: false,
  };
}

export function linkRunAbortSignal(
  controller: AbortController,
  signal?: AbortSignal,
): () => void {
  if (!signal) {
    return () => {};
  }
  const abortFromCaller = (): void => {
    controller.abort(signal.reason ?? "Run aborted by caller signal.");
  };
  if (signal.aborted) {
    abortFromCaller();
    return () => {};
  }
  signal.addEventListener("abort", abortFromCaller, { once: true });
  return () => signal.removeEventListener("abort", abortFromCaller);
}

function readPartialPhaseResult(error: unknown): ThroughputPhaseResult | null {
  if (error instanceof PartialThroughputPhaseError) {
    return error.partialPhaseResult;
  }
  if (typeof error === "object" && error !== null && "partialPhaseResult" in error) {
    return (error as { partialPhaseResult: ThroughputPhaseResult }).partialPhaseResult;
  }
  return null;
}

function errorCodeForPhase(phase: SpeedTestPhase | null): SpeedTestError["code"] {
  switch (phase) {
    case "idle-latency":
      return "latency-failed";
    case "download":
      return "download-failed";
    case "upload":
      return "upload-failed";
    case "finalize":
    case null:
      return "internal-error";
  }
}
