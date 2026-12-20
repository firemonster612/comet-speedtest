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
  nowMs,
  RunActiveError,
  runningState,
  settledState,
  toSpeedTestError,
  updateProgress,
} from "./lifecycle";
import {
  type DeterministicPhaseAdapter,
  type PhaseEventSink,
  type WorkerPhaseOptions,
  type ThroughputPhaseResult,
  runWorkerPhase,
} from "./phases";
import { countOrigins, planPhases, planWorkers, probeOrigins } from "./phaseTargets";
import {
  applyUploadProtocol,
  buildFailureOutcome,
  buildSuccessResult,
  budgetDeadlines,
  createRunDiagnostics,
  linkRunAbortSignal,
  measurementBasisFor,
  phaseProgress,
  resolveRunSelection,
  resolveRunTransports,
  transportMissingError,
} from "./runHelpers";

type PhaseRequest = Omit<WorkerPhaseOptions, "emit">;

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
    const startMs = nowMs();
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

      const { signal } = controller;
      const probes =
        this.config.test.latency.reachabilityCheck && !this.adapter
          ? await probeOrigins(this.config, selection, signal)
          : undefined;
      const targets = planPhases(this.config, diagnostics, probes);
      if (!this.adapter) applyUploadProtocol(this.config, diagnostics);

      if (selection.phases.includes("idle-latency")) {
        this.enterPhase("idle-latency", signal);
        idleResult = await this.runIdleLatency(targets.latency, signal);
        this.emitEvent({
          type: "phase-complete",
          phase: "idle-latency",
          result: idleResult,
        });
      }

      const idle = idleResult?.medianMs;
      diagnostics.longPath = idle != null && idle > 50;
      const deadlines = budgetDeadlines(
        startMs,
        nowMs(),
        idle,
        selectedThroughputPhases.length,
      );
      const request = (phase: ThroughputPhase): PhaseRequest => {
        const transport = diagnostics.actualTransports[phase];
        if (!transport) throw transportMissingError(phase);
        return {
          phase,
          config: this.config,
          runId,
          signal,
          uploadTransport: transport,
          loadedLatency: selection.loadedLatency[phase],
          workerTargets: planWorkers(
            this.config,
            diagnostics,
            phase,
            targets[phase],
            idle ?? 0,
          ),
          latencyTarget: targets.latency,
          idleRttMs: idle ?? 0,
          budgetDeadline: deadlines[phase],
          progress: phaseProgress(diagnostics, phase),
        };
      };

      if (selection.phases.includes("download")) {
        this.enterPhase("download", signal);
        downloadResult = await this.runThroughput(request("download"));
        diagnostics.stopReason.download = downloadResult.stopReason ?? null;
        diagnostics.downloadReceiptsStartMs = downloadResult.receiptsStartMs ?? null;
        diagnostics.downloadCountingFallback = downloadResult.countingFallback ?? null;
        if (downloadResult.counting === "server") {
          diagnostics.downloadCounting = "server";
          diagnostics.measurementBasis.download = "server download receipts";
        }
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
        this.enterPhase("upload", signal);
        uploadResult = await this.runUploadWithRuntimeFallback(
          request("upload"),
          diagnostics,
        );
        diagnostics.stopReason.upload = uploadResult.stopReason ?? null;
        diagnostics.uploadReceiptsStartMs = uploadResult.receiptsStartMs ?? null;
        diagnostics.uploadCountingFallback = uploadResult.countingFallback ?? null;
        if (uploadResult.counting === "server") {
          diagnostics.uploadCounting = "server";
          diagnostics.measurementBasis.upload = "server upload receipts";
        }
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

  private async runIdleLatency(
    target: string,
    signal: AbortSignal,
  ): Promise<LatencyResult> {
    let open = true;
    const emit = (sample: LatencySample): void => {
      if (open) {
        this.emitLatency(sample);
      }
    };
    try {
      return await (this.adapter
        ? this.adapter.runIdleLatency({ config: this.config, signal, emit })
        : runIdleLatency(target, this.config.test.latency, emit, signal));
    } finally {
      open = false;
    }
  }

  private async runThroughput(request: PhaseRequest) {
    let open = true;
    const emit: PhaseEventSink = {
      sample: (sample) => open && this.emitSample(sample),
      window: (window) => open && this.emitEvent({ type: "window", window }),
      latency: (sample) => open && this.emitLatency(sample),
    };
    try {
      if (!this.adapter) return await runWorkerPhase({ ...request, emit });
      const { phase, config, signal, loadedLatency, workerTargets } = request;
      request.progress.origins.used = countOrigins(workerTargets);
      request.progress.workers.selected = request.progress.workers.measured =
        workerTargets.length;
      return await this.adapter.runPhase({
        phase,
        config,
        signal,
        loadedLatency,
        workerTargets,
        emit,
      });
    } finally {
      open = false;
    }
  }

  private async runUploadWithRuntimeFallback(
    request: PhaseRequest,
    diagnostics: SpeedTestDiagnostics,
  ) {
    const { latestSample, latestLatencySample } = this.state;
    try {
      return await this.runThroughput(request);
    } catch (error) {
      if (
        request.signal.aborted ||
        request.progress.dataLimit.reached ||
        request.uploadTransport !== "fetch-stream" ||
        !this.config.test.upload.allowFallback ||
        !diagnostics.capabilityReport.xhrUpload
      ) {
        throw error;
      }
      const { progress, budgetDeadline = Infinity } = request;
      if (progress.firstByteAt !== undefined && nowMs() >= budgetDeadline) throw error;
      const failure = error instanceof Error ? error.message : String(error);
      const reason = `fetch upload streaming failed at runtime (${failure}); fell back to xhr-chunked`;
      diagnostics.actualTransports.upload = "xhr-chunked";
      diagnostics.measurementBasis = measurementBasisFor(diagnostics.actualTransports);
      diagnostics.fallbackReasons.push(reason);
      this.state = updateProgress(this.state, { latestSample, latestLatencySample });
      this.emitEvent({ type: "phase-reset", phase: "upload", reason });
      const upload = await this.runThroughput({
        ...request,
        uploadTransport: "xhr-chunked",
      });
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
