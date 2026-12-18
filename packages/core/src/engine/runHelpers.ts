import {
  normalizeConfig,
  normalizeTestSelection,
  type NormalizedSpeedTestConfig,
  type NormalizedTestSelectionConfig,
} from "@comet-speedtest/config";

import { probeReachability } from "../latency/latencyProbe";
import { gradeBufferbloat } from "../results/bufferbloat";
import type {
  CapabilityReport,
  LatencyResult,
  PartialResult,
  RunOutcome,
  SpeedTestConfig,
  SpeedTestDiagnostics,
  SpeedTestError,
  SpeedTestPhase,
  SpeedTestResult,
  SpeedTestRunOptions,
  SpeedTestState,
  ThroughputPhase,
} from "../results/resultTypes";
import { type ResolvedTransports, resolveTransports } from "../transport/registry";
import { toSpeedTestError } from "./lifecycle";
import { PartialThroughputPhaseError, type ThroughputPhaseResult } from "./phases";

export function createRunDiagnostics(input: {
  config: NormalizedSpeedTestConfig;
  selection: NormalizedTestSelectionConfig;
  selectedThroughputPhases: readonly ThroughputPhase[];
  capabilities: CapabilityReport;
}): SpeedTestDiagnostics {
  const { config, selection, selectedThroughputPhases, capabilities } = input;
  return {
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
    workersRequested: {
      download: selectedThroughputPhases.includes("download")
        ? config.test.download.workers
        : 0,
      upload: selectedThroughputPhases.includes("upload")
        ? config.test.upload.workers
        : 0,
    },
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
  const latency = {
    idle: ctx.idle,
    underDownloadLoad: ctx.download?.loadedLatency ?? null,
    underUploadLoad: ctx.upload?.loadedLatency ?? null,
  };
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

/**
 * Pre-flight connectivity gate. Probes every distinct target the selected run
 * will actually use (download / upload / latency) and throws a typed
 * `target-unreachable` error on the first one that can't be reached at all.
 */
export async function assertTargetsReachable(
  config: NormalizedSpeedTestConfig,
  selection: NormalizedTestSelectionConfig,
  signal: AbortSignal,
): Promise<void> {
  const targets = reachabilityTargets(config, selection);
  const probes = await Promise.all(
    targets.map(async (target) => ({
      target,
      probe: await probeReachability(target, config.test.latency, signal),
    })),
  );
  for (const { target, probe } of probes) {
    if (!probe.reachable) {
      throw {
        code: "target-unreachable",
        message: `Couldn't reach the test server at ${target} (${probe.reason}). Check that the URL is correct, the server is running, and that it allows requests from this page (CORS).`,
        recoverable: true,
      } satisfies SpeedTestError;
    }
  }
}

/** The distinct target URLs the selected run will exercise, deduped. */
function reachabilityTargets(
  config: NormalizedSpeedTestConfig,
  selection: NormalizedTestSelectionConfig,
): string[] {
  const { targets } = config;
  const { enabled: latencyEnabled, idleRequests } = config.test.latency;
  const urls = new Set<string>();
  if (latencyEnabled && idleRequests > 0 && selection.phases.includes("idle-latency")) {
    urls.add(targets.latency);
  }
  if (selection.phases.includes("download")) {
    urls.add(targets.download);
  }
  if (selection.phases.includes("upload")) {
    urls.add(targets.upload);
  }
  if (
    latencyEnabled &&
    ((selection.phases.includes("download") && selection.loadedLatency.download) ||
      (selection.phases.includes("upload") && selection.loadedLatency.upload))
  ) {
    urls.add(targets.latency);
  }
  return [...urls];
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

export function resolveEngineConfig(
  config: SpeedTestConfig,
  baseUrl?: string,
): NormalizedSpeedTestConfig {
  if ("diagnostics" in config && "configHash" in config.diagnostics) {
    return config;
  }
  return normalizeConfig(config, {
    baseUrl:
      baseUrl ??
      (typeof location === "undefined" ? "http://localhost/" : location.href),
  });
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

export function cloneSpeedTestState(state: SpeedTestState): SpeedTestState {
  if (state.result !== null || state.error !== null) {
    return structuredCloneSafe(state);
  }
  return {
    status: state.status,
    phase: state.phase,
    runId: state.runId,
    startedAt: state.startedAt,
    completedAt: state.completedAt,
    latestSample: state.latestSample
      ? {
          ...state.latestSample,
          workerBreakdown: state.latestSample.workerBreakdown.map((item) => ({
            ...item,
          })),
        }
      : null,
    latestLatencySample: state.latestLatencySample
      ? { ...state.latestLatencySample }
      : null,
    result: null,
    error: null,
  };
}

function structuredCloneSafe<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fall through if an error cause carries a non-cloneable value (e.g. a function).
    }
  }
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      item instanceof Error
        ? { name: item.name, message: item.message }
        : typeof item === "function"
          ? String(item)
          : item,
    ),
  ) as T;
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
