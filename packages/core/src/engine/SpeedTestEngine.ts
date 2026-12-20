import type {
  NormalizedSpeedTestConfig,
  NormalizedTestSelectionConfig,
} from "../config";
import { runIdleLatency } from "../latency/latencyProbe";
import type {
  CapabilityReport,
  LatencyResult,
  LatencySample,
  RunOutcome,
  SpeedTestConfig,
  SpeedTestDiagnostics,
  SpeedTestEngine as SpeedTestEngineInterface,
  SpeedTestEvent,
  SpeedTestEventHandler,
  SpeedTestPhase,
  SpeedTestRunOptions,
  SpeedTestState,
  SpeedTestSubscriber,
  ThroughputPhase,
  Unsubscribe,
} from "../results/resultTypes";
import { detectCapabilities } from "../transport/capabilities";
import { resolveEngineConfig } from "./engineConfig";
import { EngineEventBus } from "./eventBus";
import {
  cloneSpeedTestState,
  errorState,
  initialState,
  makeRunId,
  RunActiveError,
  runningState,
  settledState,
  toSpeedTestError,
  updateProgress,
} from "./lifecycle";
import {
  type DeterministicPhaseAdapter,
  type PhaseEventSink,
  type ThroughputPhaseResult,
  runWorkerPhase,
} from "./phases";
import { planPhases, probeOrigins, type PhasePlan } from "./phaseTargets";
import {
  buildFailureOutcome,
  buildSuccessResult,
  createRunDiagnostics,
  linkRunAbortSignal,
  measurementBasisFor,
  resolveRunSelection,
  resolveRunTransports,
  transportMissingError,
} from "./runHelpers";

export interface SpeedTestEngineOptions {
  baseUrl?: string;
  capabilities?: CapabilityReport;
  measurementAdapter?: DeterministicPhaseAdapter;
}

export class SpeedTestEngine implements SpeedTestEngineInterface {
  private readonly events = new EngineEventBus();
  private readonly config: NormalizedSpeedTestConfig;
  private readonly adapter: DeterministicPhaseAdapter | undefined;
  private state: SpeedTestState = initialState();
  private activeController: AbortController | null = null;
  private fetchUploadFailure: string | null = null;

  constructor(
    config: SpeedTestConfig,
    private readonly options: SpeedTestEngineOptions = {},
  ) {
    this.config = resolveEngineConfig(config, options.baseUrl);
    this.adapter = options.measurementAdapter;
  }

  getConfig(): NormalizedSpeedTestConfig {
    return this.config;
  }

  async run(options: SpeedTestRunOptions = {}): Promise<RunOutcome> {
    if (this.state.status === "running") {
      throw new RunActiveError();
    }

    let selection: NormalizedTestSelectionConfig;
    try {
      selection = resolveRunSelection(this.config.test.selection, options);
    } catch (error) {
      return this.failSelection(error);
    }
    const selectedThroughputPhases = selection.phases.filter(
      (phase): phase is ThroughputPhase => phase === "download" || phase === "upload",
    );
    const runId = makeRunId();
    const startedAt = new Date().toISOString();
    const controller = new AbortController();
    const unlinkSignal = linkRunAbortSignal(controller, options.signal);
    this.activeController = controller;
    this.state = runningState(runId, startedAt);

    const diagnostics = createRunDiagnostics({
      config: this.config,
      selection,
      selectedThroughputPhases,
      capabilities: this.options.capabilities ?? detectCapabilities(),
    });

    let idleResult: LatencyResult | null = null;
    let downloadResult: ThroughputPhaseResult | null = null;
    let uploadResult: ThroughputPhaseResult | null = null;

    let outcome: RunOutcome;
    try {
      this.emitEvent({ type: "start", runId, config: this.config });
      controller.signal.throwIfAborted();

      const transports = resolveRunTransports(
        this.config,
        selectedThroughputPhases,
        diagnostics.capabilityReport,
        this.fetchUploadFailure,
      );
      diagnostics.requestedTransports = transports.requested;
      diagnostics.actualTransports = transports.actual;
      diagnostics.measurementBasis = measurementBasisFor(transports.actual);
      diagnostics.fallbackReasons = transports.fallbackReasons;

      if (selection.phases.includes("idle-latency")) {
        this.enterPhase("idle-latency", controller.signal);
        idleResult = await this.runIdleLatency(controller.signal);
        this.emitEvent({
          type: "phase-complete",
          phase: "idle-latency",
          result: idleResult,
        });
      }

      const idleRttMs = idleResult?.medianMs ?? 0;
      const blocked =
        this.config.test.latency.reachabilityCheck && !this.adapter
          ? await probeOrigins(this.config, selection, idleRttMs, controller.signal)
          : new Map<string, string>();
      const plans = planPhases(this.config, diagnostics, idleRttMs, blocked);

      if (selection.phases.includes("download")) {
        const downloadTransport = transports.actual.download;
        if (!downloadTransport) {
          throw transportMissingError("download");
        }
        this.enterPhase("download", controller.signal);
        downloadResult = await this.runThroughput(
          "download",
          runId,
          downloadTransport,
          selection.loadedLatency.download,
          plans.download,
          controller.signal,
        );
        diagnostics.workersStarted.download = downloadResult.workersStarted;
        diagnostics.httpProtocol.download = downloadResult.httpProtocol ?? null;
        diagnostics.errors.push(...downloadResult.workerErrors);
        this.emitEvent({
          type: "phase-complete",
          phase: "download",
          result: downloadResult.throughput,
        });
      }

      if (selection.phases.includes("upload")) {
        const uploadTransport = transports.actual.upload;
        if (!uploadTransport) {
          throw transportMissingError("upload");
        }
        this.enterPhase("upload", controller.signal);
        uploadResult = await this.runUploadWithRuntimeFallback(
          runId,
          uploadTransport,
          selection.loadedLatency.upload,
          plans.upload,
          diagnostics,
          controller.signal,
        );
        diagnostics.workersStarted.upload = uploadResult.workersStarted;
        diagnostics.httpProtocol.upload = uploadResult.httpProtocol ?? null;
        diagnostics.errors.push(...uploadResult.workerErrors);
        this.emitEvent({
          type: "phase-complete",
          phase: "upload",
          result: uploadResult.throughput,
        });
      }

      this.enterPhase("finalize", controller.signal);
      const result = buildSuccessResult({
        runId,
        startedAt,
        configHash: this.config.diagnostics.configHash,
        idle: idleResult,
        download: downloadResult,
        upload: uploadResult,
        diagnostics,
      });
      controller.signal.throwIfAborted();
      outcome = { ok: true, result };
    } catch (error) {
      outcome = buildFailureOutcome(error, {
        aborted: controller.signal.aborted,
        configHash: this.config.diagnostics.configHash,
        phase: this.state.phase,
        diagnostics,
        runId,
        startedAt,
        idle: idleResult,
        download: downloadResult,
        upload: uploadResult,
      });
    } finally {
      unlinkSignal();
    }
    this.settleRun(outcome, controller.signal.aborted);
    return outcome;
  }

  /**
   * Release the engine and record terminal state before publishing, because a
   * `result` or `error` listener may synchronously start the next run.
   */
  private settleRun(outcome: RunOutcome, aborted: boolean): void {
    this.activeController = null;
    this.state = settledState(this.state, outcome, aborted);
    this.emitEvent(
      outcome.ok
        ? { type: "result", result: outcome.result }
        : { type: "error", error: outcome.error },
    );
  }

  private failSelection(error: unknown): RunOutcome {
    const speedError = toSpeedTestError(error, {
      code: "config-invalid",
      message: "Invalid run selection.",
      recoverable: true,
    });
    this.state = errorState(speedError);
    this.emitEvent({ type: "error", error: speedError });
    return { ok: false, error: speedError, partial: null };
  }

  stop(reason = "User stopped the run."): void {
    this.activeController?.abort(reason);
  }

  on<TEvent extends SpeedTestEvent["type"]>(
    event: TEvent,
    handler: SpeedTestEventHandler<TEvent>,
  ): Unsubscribe {
    return this.events.on(event, handler);
  }

  subscribe(listener: SpeedTestSubscriber): Unsubscribe {
    return this.events.onAny(listener);
  }

  getState(): SpeedTestState {
    return cloneSpeedTestState(this.state);
  }

  private async runIdleLatency(signal: AbortSignal): Promise<LatencyResult> {
    let open = true;
    const emit = (sample: LatencySample): void => {
      if (open) {
        this.emitLatency(sample);
      }
    };
    try {
      return await (this.adapter
        ? this.adapter.runIdleLatency({ config: this.config, signal, emit })
        : runIdleLatency(
            this.config.targets.latency,
            this.config.test.latency,
            emit,
            signal,
          ));
    } finally {
      open = false;
    }
  }

  private async runThroughput(
    phase: "download" | "upload",
    runId: string,
    uploadTransport: "fetch-stream" | "xhr-chunked",
    loadedLatency: boolean,
    plan: PhasePlan,
    signal: AbortSignal,
  ) {
    let open = true;
    const emit: PhaseEventSink = {
      sample: (sample) => open && this.emitSample(sample),
      window: (window) => open && this.emitEvent({ type: "window", window }),
      latency: (sample) => open && this.emitLatency(sample),
    };
    try {
      if (this.adapter) {
        plan.origins.used = new Set(
          plan.workerTargets.map((url) => new URL(url).origin),
        ).size;
      }
      const options = {
        phase,
        config: this.config,
        signal,
        loadedLatency,
        emit,
        workerTargets: plan.workerTargets,
      };
      return await (this.adapter
        ? this.adapter.runPhase(options)
        : runWorkerPhase({ ...options, runId, uploadTransport, plan }));
    } finally {
      open = false;
    }
  }

  private async runUploadWithRuntimeFallback(
    runId: string,
    uploadTransport: "fetch-stream" | "xhr-chunked",
    loadedLatency: boolean,
    plan: PhasePlan,
    diagnostics: SpeedTestDiagnostics,
    signal: AbortSignal,
  ) {
    const { latestSample, latestLatencySample } = this.state;
    try {
      return await this.runThroughput(
        "upload",
        runId,
        uploadTransport,
        loadedLatency,
        plan,
        signal,
      );
    } catch (error) {
      if (
        signal.aborted ||
        plan.dataLimit.reached ||
        uploadTransport !== "fetch-stream" ||
        !this.config.test.upload.allowFallback ||
        !diagnostics.capabilityReport.xhrUpload
      ) {
        throw error;
      }
      const failure = error instanceof Error ? error.message : String(error);
      const reason = `fetch upload streaming failed at runtime (${failure}); fell back to xhr-chunked`;
      diagnostics.actualTransports.upload = "xhr-chunked";
      diagnostics.measurementBasis = measurementBasisFor(diagnostics.actualTransports);
      diagnostics.fallbackReasons.push(reason);
      this.state = updateProgress(this.state, { latestSample, latestLatencySample });
      this.emitEvent({ type: "phase-reset", phase: "upload", reason });
      const upload = await this.runThroughput(
        "upload",
        runId,
        "xhr-chunked",
        loadedLatency,
        plan,
        signal,
      );
      this.fetchUploadFailure = failure;
      return upload;
    }
  }

  private emitEvent(event: SpeedTestEvent): void {
    // `this.state` is replaced, never mutated in place, so passing the reference
    // captures the exact state for this event while eventBus clones per subscriber.
    this.events.emit(event, this.state);
  }

  private enterPhase(phase: SpeedTestPhase, signal: AbortSignal): void {
    signal.throwIfAborted();
    this.state = updateProgress(this.state, { phase });
    this.emitEvent({ type: "phase-start", phase });
  }

  private emitSample(
    sample: Extract<SpeedTestEvent, { type: "sample" }>["sample"],
  ): void {
    this.state = updateProgress(this.state, { latestSample: sample });
    this.emitEvent({ type: "sample", sample });
  }

  private emitLatency(sample: LatencySample): void {
    if (sample.ok) {
      this.state = updateProgress(this.state, { latestLatencySample: sample });
    }
    this.emitEvent({ type: "latency-sample", sample });
  }
}
