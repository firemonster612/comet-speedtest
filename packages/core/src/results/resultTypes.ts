import type {
  NormalizedSpeedTestConfig,
  RuntimeConfig,
  RuntimeTestSelectionConfig,
  SpeedTestRunPhase,
} from "../config";

export type SpeedTestPhase = "idle-latency" | "download" | "upload" | "finalize";
export type ThroughputPhase = "download" | "upload";

export interface SpeedSample {
  phase: ThroughputPhase;
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
  bytes: number;
  bitsPerSecond: number;
  warmup: boolean;
  workerBreakdown: Array<{ workerId: string; bytes: number }>;
}

export interface SpeedWindow {
  phase: ThroughputPhase;
  index: number;
  sampleCount: number;
  startedAtMs: number;
  endedAtMs: number;
  averageBitsPerSecond: number;
  sampleIndexes: number[];
  warmup: boolean;
}

export interface LatencySample {
  phase: "idle" | "download" | "upload";
  startedAtMs: number;
  endedAtMs: number;
  latencyMs: number;
  ok: boolean;
}

export interface LatencyResult {
  meanMs: number | null;
  medianMs: number | null;
  /** Interquartile mean (central 50% mean with fractional boundary weights). */
  iqmMs?: number | null;
  minMs: number | null;
  maxMs: number | null;
  p95Ms: number | null;
  /**
   * Mean of the absolute differences between consecutive successful samples
   * (RFC 3393 IPDV) — "how much the round-trip bounces". `null` when fewer than
   * two successful samples exist. Computed in chronological order, not sorted.
   */
  jitterMs: number | null;
  samples: LatencySample[];
}

export type BufferbloatGrade = "A" | "B" | "C" | "D" | "F";

/** Latency added under load, and its grade, for one direction (download/upload). */
export interface BufferbloatDirection {
  loadedLatencyMs: number;
  addedLatencyMs: number;
  grade: BufferbloatGrade;
}

/**
 * Latency added under load relative to idle, graded A–F. The top-level `grade`
 * is taken on the worst of the two directions (whichever saturated link bloats
 * more); `download` and `upload` carry each direction's own added latency and
 * grade so they can be reported separately. Top-level fields are `null` when
 * idle or loaded latency was not measured; a direction is `null` when that
 * direction's loaded latency is missing.
 */
export interface BufferbloatResult {
  idleLatencyMs: number | null;
  loadedLatencyMs: number | null;
  addedLatencyMs: number | null;
  grade: BufferbloatGrade | null;
  download: BufferbloatDirection | null;
  upload: BufferbloatDirection | null;
}

export interface ThroughputResult {
  bitsPerSecond: number;
  bytesTransferred: number;
  durationMs: number;
  sampleIntervalMs: number;
  samplesPerWindow: number;
  measuredWindowCount: number;
  warmupWindowCount: number;
  samples?: SpeedSample[];
  windows?: SpeedWindow[];
}

export interface CapabilityReport {
  fetchResponseStreaming: boolean;
  fetchRequestStreaming: boolean;
  xhrUpload: boolean;
  workers: boolean;
  abortController: boolean;
}

export type StopReason = "stable" | "cap" | "trend" | "budget" | "dataLimit";
export interface CountingFallback {
  reason:
    | "http-429"
    | "http-error"
    | "network"
    | "timeout"
    | "invalid-receipt"
    | "short-path"
    | "proxy-suspected"
    | "no-receipts"
    | "no-first-receipt"
    | "insufficient-receipts"
    /** The server registered fewer download requests than had responded. */
    | "registration-mismatch"
    /** Three download receipts in a row brought no new reading. */
    | "stale-receipts"
    /** The server said it can't count this test; `detail` gives its reason. */
    | "server-uncounted";
  status?: number;
  /** The server's reason, such as `shared-connection`, with `server-uncounted`. */
  detail?: string;
  /** Elapsed from phase start to the switch to browser counting. */
  atMs: number;
}

export type UploadMethod = "PUT" | "POST";

/** Why the PUT check failed and XHR uploads used POST. */
export interface UploadMethodFallback {
  reason: "http-error" | "network" | "timeout";
  status?: number;
}

export interface SpeedTestDiagnostics {
  stopReason: Record<ThroughputPhase, StopReason | null>;
  /**
   * `server` when download receipts counted what reached the client's
   * sockets, SACKed data included, rather than the browser's in-order reads.
   */
  downloadCounting: "server" | "client";
  /** First phase with receipts. Missing RTTs are null. */
  proxy?: {
    serverRttMs: number | null;
    browserMinRttMs: number | null;
    detected: boolean;
  };
  /** Why the download used browser counts. */
  downloadCountingFallback?: CountingFallback | null;
  /** Elapsed from download phase start to the first successful receipt. */
  downloadReceiptsStartMs: number | null;
  /**
   * Loss while the download filled the line: the share of segments the
   * server resent after warmup, less resends the receiver already had, from
   * download receipts. A full bottleneck queue drops packets even on a healthy
   * line, so this is not the idle line's loss. `null` without server
   * counting or a server that reports it.
   */
  loss: {
    download: { retransmitRate: number; basis: "server" } | null;
  };
  uploadCounting: "server" | "client";
  /** Null unless a configured receipt endpoint gave way to browser counts. */
  uploadCountingFallback?: CountingFallback | null;
  /** Elapsed from upload phase start to the first successful receipt. */
  uploadReceiptsStartMs: number | null;
  /**
   * Method of every upload request. XHR uploads use PUT when one PUT succeeds
   * before the workers start; streaming uploads always POST. `null` when the
   * test sent no upload requests.
   */
  uploadMethod: UploadMethod | null;
  /** Null unless the PUT check failed and XHR uploads used POST. */
  uploadMethodFallback: UploadMethodFallback | null;
  userAgent: string;
  testSelection: {
    phases: SpeedTestRunPhase[];
    loadedLatency: Record<ThroughputPhase, boolean>;
  };
  requestedTransports: Record<ThroughputPhase, string | null>;
  actualTransports: Record<ThroughputPhase, "fetch-stream" | "xhr-chunked" | null>;
  measurementBasis: Record<ThroughputPhase, string | null>;
  /**
   * HTTP protocol each phase ran over (`"h2"`, `"http/1.1"`, `"h3"`), from
   * `PerformanceResourceTiming.nextHopProtocol`. `null` when unknown, such as a
   * cross-origin endpoint without `Timing-Allow-Origin`.
   */
  httpProtocol: Record<ThroughputPhase, string | null>;
  /** Planned transport across active throughput origins. HTTP/3 multiplexes like HTTP/2. */
  transport: "h1" | "h2" | "mixed" | null;
  /** Planned parallel connections. Unknown HTTPS protocols default to HTTP/2. */
  connections: Record<
    ThroughputPhase,
    { origin: string; protocol: "http/1.1" | "h2" | "h3"; connections: number }[]
  >;
  fallbackReasons: string[];
  restricted: boolean;
  longPath: boolean;
  /**
   * The upload added under 3% to idle latency, so it never filled the
   * bottleneck queue: packet loss, not link capacity, set its speed.
   */
  lossLimited: boolean;
  variability: Record<
    ThroughputPhase,
    {
      cv: number | null;
      variable: boolean;
      low: number | null;
      high: number | null;
      varied: boolean;
    } | null
  >;
  origins: Record<
    ThroughputPhase,
    { advertised: number; reachable: number; used: number }
  >;
  dataLimit: Record<
    ThroughputPhase,
    { maxBytes: number | null; reached: boolean; measuredFromWarmup?: boolean }
  >;
  workers: Record<
    ThroughputPhase,
    { selected: number; measured: number; late: number }
  >;
  workersRequested: Record<ThroughputPhase, number>;
  workersStarted: Record<ThroughputPhase, number>;
  capabilityReport: CapabilityReport;
  configSource: string;
  errors: SpeedTestError[];
  submission?: { ok: boolean; status?: number; message?: string };
}

export interface SpeedTestResult {
  runId: string;
  startedAt: string;
  completedAt: string;
  configHash: string;
  download: ThroughputResult | null;
  upload: ThroughputResult | null;
  latency: {
    idle: LatencyResult | null;
    underDownloadLoad: LatencyResult | null;
    underUploadLoad: LatencyResult | null;
  };
  bufferbloat: BufferbloatResult;
  diagnostics: SpeedTestDiagnostics;
}

/**
 * The phases that finished before a run failed or was stopped, plus the
 * run diagnostics captured so far. This is the typed replacement for the old
 * untyped `error.diagnostics.speedTest.partialResult` side channel — it travels
 * on {@link RunOutcome} when `ok` is `false`.
 */
export interface PartialResult {
  runId: string;
  startedAt: string;
  completedAt: string;
  configHash: string;
  completedPhases: {
    idleLatency: LatencyResult | null;
    download: ThroughputResult | null;
    underDownloadLoad: LatencyResult | null;
    upload: ThroughputResult | null;
    underUploadLoad: LatencyResult | null;
  };
  diagnostics: SpeedTestDiagnostics;
}

export type SpeedTestErrorCode =
  | "config-load-failed"
  | "config-invalid"
  | "transport-unsupported"
  | "target-unreachable"
  | "download-failed"
  | "upload-failed"
  | "latency-failed"
  | "worker-start-failed"
  | "aborted"
  | "timeout"
  /** An untyped failure outside a measured phase (before the first phase, or while finalizing). */
  | "internal-error";

export interface SpeedTestError {
  code: SpeedTestErrorCode;
  message: string;
  phase?: SpeedTestPhase;
  cause?: unknown;
  recoverable: boolean;
  diagnostics?: Record<string, unknown>;
}

export type SpeedTestEvent =
  | { type: "start"; runId: string; config: NormalizedSpeedTestConfig }
  | { type: "phase-start"; phase: SpeedTestPhase }
  | { type: "sample"; sample: SpeedSample }
  /**
   * The phase is starting over (for example after a runtime transport fallback).
   * Discard every sample, window and loaded-latency sample already emitted for it.
   */
  | { type: "phase-reset"; phase: ThroughputPhase; reason: string }
  | { type: "window"; window: SpeedWindow }
  | { type: "latency-sample"; sample: LatencySample }
  | { type: "phase-complete"; phase: "idle-latency"; result: LatencyResult }
  | { type: "phase-complete"; phase: ThroughputPhase; result: ThroughputResult }
  | { type: "result"; result: SpeedTestResult }
  | { type: "error"; error: SpeedTestError };

interface NoRun {
  runId: null;
  startedAt: null;
  phase: null;
  latestSample: null;
  latestLatencySample: null;
}

interface StartedRun {
  runId: string;
  startedAt: string;
  phase: SpeedTestPhase | null;
  latestSample: SpeedSample | null;
  latestLatencySample: LatencySample | null;
}

interface Pending {
  completedAt: null;
  result: null;
  error: null;
}

interface Failure {
  completedAt: string;
  result: null;
  error: SpeedTestError;
}

/** A snapshot. Invalid selection can fail before the engine starts a run. */
export type SpeedTestState = Readonly<
  | (NoRun & Pending & { status: "idle" })
  | (StartedRun & Pending & { status: "running" })
  | (StartedRun & {
      status: "complete";
      phase: null;
      completedAt: string;
      result: SpeedTestResult;
      error: null;
    })
  | ((NoRun | StartedRun) & Failure & { status: "error" })
  | (StartedRun & Failure & { status: "aborted" })
>;

export type SpeedTestConfig = RuntimeConfig | NormalizedSpeedTestConfig;
export type Unsubscribe = () => void;
export type SpeedTestEventHandler<TEvent extends SpeedTestEvent["type"]> = (
  event: Extract<SpeedTestEvent, { type: TEvent }>,
) => void;
export type SpeedTestSubscriber = (
  state: SpeedTestState,
  event: SpeedTestEvent,
) => void;

/**
 * The outcome of a single {@link SpeedTestEngine.run}. A measurement failure is
 * a value, not a thrown error: inspect `ok`, then read `result` or
 * `error` + `partial`. `run()` only ever *throws* for misuse: starting a run
 * while one is already active rejects with a `RunActiveError`.
 */
export type RunOutcome =
  | { ok: true; result: SpeedTestResult }
  | { ok: false; error: SpeedTestError; partial: PartialResult | null };

export interface SpeedTestEngine {
  run(options?: SpeedTestRunOptions): Promise<RunOutcome>;
  stop(reason?: string): void;
  on<TEvent extends SpeedTestEvent["type"]>(
    event: TEvent,
    handler: SpeedTestEventHandler<TEvent>,
  ): Unsubscribe;
  /** Subscribe to every event with the latest cloned engine state snapshot. */
  subscribe(listener: SpeedTestSubscriber): Unsubscribe;
  getState(): SpeedTestState;
  /** The normalized config this engine runs — defaults filled, hash computed. */
  getConfig(): NormalizedSpeedTestConfig;
}

export interface SpeedTestRunOptions {
  selection?: RuntimeTestSelectionConfig;
  /** Optional caller AbortSignal to cancel the run without calling `stop()`. */
  signal?: AbortSignal;
}
