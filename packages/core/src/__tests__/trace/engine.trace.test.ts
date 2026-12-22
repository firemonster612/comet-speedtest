/**
 * Records traces of the real SpeedTestEngine for trace validation against
 * formal/engine/EngineTrace.tla. `pnpm formal` and `pnpm formal:quick` run this file with
 * vitest.trace.config.ts and reads each scenario's trace from `task.meta`.
 *
 * Every line is an observation a caller of the public API can make: a run()
 * or stop() the scenario makes, each call the engine makes to the scripted
 * adapter, an input that adapter gives the engine (each callback it calls,
 * each adapter call it settles), an event the engine dispatches, or how a
 * run() promise settles.
 */
import { describe, it, type TaskMeta, vi } from "vitest";

import type { RuntimeConfig, SpeedTestRunPhase } from "../../config";
import type { SpeedTestEngine, SpeedTestEvent } from "../../results/resultTypes";
import {
  createTestSpeedTest,
  type DeterministicPhaseAdapter,
  type IdleLatencyOptions,
  PartialThroughputPhaseError,
  type PhaseOptions,
  SyntheticMeasurementAdapter,
} from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

interface TraceLine {
  k: string;
  r?: number;
  p?: string;
  a?: number;
  ps?: string[];
}

declare module "vitest" {
  interface TaskMeta {
    /** The spec constants this trace is checked under, then its observations. */
    trace?: [
      { constants: Record<string, number | string | number[] | boolean[] | string[]> },
      ...TraceLine[],
    ];
  }
}

type Phase = SpeedTestRunPhase;
/** Browser capabilities and config, as EngineRun's FetchChoices, XhrChoices and FallbackChoices. */
interface Caps {
  fetch?: boolean;
  xhr?: boolean;
  fallback?: boolean;
}
type Selection = Phase[] | "invalid";

/** One adapter call: the emit callbacks and the promise the engine awaits. */
interface AdapterCall {
  r: number;
  p: Phase;
  a: number;
  idle?: IdleLatencyOptions;
  phase?: PhaseOptions;
  resolve: (value: never) => void;
  reject: (error: unknown) => void;
}

const synthetic = new SyntheticMeasurementAdapter();
const quietSink = { sample() {}, window() {}, latency() {} };
const LOGGED_EVENTS = [
  "start",
  "phase-start",
  "phase-complete",
  "phase-reset",
  "sample",
  "window",
  "latency-sample",
  "result",
  "error",
] as const satisfies readonly SpeedTestEvent["type"][];

/** Let the engine run its continuations (adapter results, promise settlements). */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

class EngineRecorder implements DeterministicPhaseAdapter {
  readonly trace: TraceLine[] = [];
  readonly engine: SpeedTestEngine;
  private readonly calls: AdapterCall[] = [];
  private readonly runIds = new Map<string, number>();
  private runCalls = 0;
  private calling = 0;
  private readonly caps: Required<Caps>;

  constructor(
    { fetch = true, xhr = true, fallback = true }: Caps,
    private readonly network?: Network,
  ) {
    this.caps = { fetch, xhr, fallback };
    const config: RuntimeConfig = {
      targets: { download: "/d", upload: "/u", latency: "/l" },
      test: {
        latency: { enabled: false },
        upload: { transport: "auto", allowFallback: fallback },
        sampling: { intervalMs: 500, warmupMs: 0, capMs: 500 },
      },
    };
    if (network) {
      const urls = ["a", "b", "c"].map((id) =>
        network.mixed && id === "b" ? "http://b.test/data" : `https://${id}.test/data`,
      );
      const phase = network.burst
        ? { autoMaxBytes: network.burst * 1_000_000, firstByteTimeoutMs: 100 }
        : { maxBytes: network.budget, firstByteTimeoutMs: 100 };
      config.targets = { download: urls, upload: urls, latency: "https://l.test/ping" };
      if (network.receipts)
        config.targets[`${network.phase}Receipts`] = "https://l.test/receipts";
      config.test = {
        selection: { loadedLatency: false },
        download: phase,
        upload: phase,
        latency: { idleRequests: network.idleMinMs ? 3 : 1, timeoutMs: 15000 },
        sampling: network.receipts
          ? { warmupMs: 500, capMs: 8000, minMeasuredMs: network.minimum ?? 500 }
          : network.stream
            ? { intervalMs: 250, warmupMs: 2000, capMs: 3000 }
            : {
                intervalMs: 100,
                capMs: network.silent
                  ? network.phase === "upload"
                    ? 4000
                    : 2400
                  : (network.firstByteMs ?? 0) > 0
                    ? 500
                    : 200,
                warmupMs: (network.warmup ?? 0) * 100,
              },
      };
      stubNetwork(this.trace, network);
    }
    this.engine = createTestSpeedTest(config, {
      ...(network ? {} : { measurementAdapter: this }),
      capabilities: {
        fetchResponseStreaming: true,
        fetchRequestStreaming: fetch,
        xhrUpload: xhr,
        workers: true,
        abortController: true,
      },
    });
    // Registered before any scenario listener, so dispatch order is log order.
    for (const type of LOGGED_EVENTS) {
      this.engine.on(type, (event) => this.logEvent(event));
    }
  }

  runIdleLatency(options: IdleLatencyOptions) {
    return this.track("idle-latency", { idle: options });
  }

  runPhase(options: PhaseOptions) {
    return this.track(options.phase, { phase: options });
  }

  private track(p: Phase, options: Pick<AdapterCall, "idle" | "phase">) {
    const r = this.currentRun();
    const a = this.calls.filter((call) => call.r === r && call.p === p).length + 1;
    this.trace.push({ k: "invoke", r, p, a });
    return new Promise<never>((resolve, reject) => {
      this.calls.push({ r, p, a, ...options, resolve, reject });
    });
  }

  private currentRun(): number {
    const { runId } = this.engine.getState();
    return (runId && this.runIds.get(runId)) || this.calling;
  }

  private sampledBytes = 0;
  private phaseStarted = 0;

  private logElapsed(p: string): void {
    this.trace.push({
      k: "elapsed",
      r: 1,
      p,
      a: performance.now() - this.phaseStarted,
    });
  }

  private logEvent(event: SpeedTestEvent): void {
    if (this.network) {
      if (event.type === "phase-start") this.phaseStarted = performance.now();
      if (event.type === "phase-complete") {
        const bytes =
          event.phase === "idle-latency" ? 0 : (event.result?.bytesTransferred ?? 0);
        this.trace.push({
          k: bytes >= this.network.budget ? "limit" : "ok",
          r: 1,
          p: event.phase,
          a: bytes,
        });
        if (event.phase !== "idle-latency") this.logElapsed(event.phase);
      }
      if (
        event.type === "phase-reset" ||
        (event.type === "error" && event.error.phase)
      ) {
        const p = event.type === "phase-reset" ? event.phase : event.error.phase!;
        this.trace.push({ k: "fail", r: 1, p, a: this.sampledBytes });
        this.logElapsed(p);
      }
      if (event.type === "result") {
        const { diagnostics } = event.result;
        const { restricted, dataLimit, stopReason } = diagnostics;
        const { phase } = this.network;
        const download = phase === "download";
        const counting = download
          ? diagnostics.downloadCounting
          : diagnostics.uploadCounting;
        if (this.network.mixed) {
          const { transport, connections, actualTransports } = event.result.diagnostics;
          this.trace.push({
            k: "plan",
            r: 1,
            p: transport ?? "",
            ps: [actualTransports.upload ?? ""],
          });
          for (const { origin, protocol, connections: count } of connections.upload)
            this.trace.push({
              k: protocol,
              r: 1,
              p: new URL(origin).hostname[0]!,
              a: count,
            });
          const { uploadMethod, uploadMethodFallback: fallback } = diagnostics;
          this.trace.push({
            k: "method",
            r: fallback?.status ?? 0,
            p: uploadMethod ?? "",
            ps: fallback ? [fallback.reason] : [],
          });
        }
        if (this.network.burst)
          this.trace.push({
            k: "cap-mb",
            r: 1,
            a: (dataLimit.download.maxBytes ?? 0) / 1_000_000,
          });
        if (this.network.silent) {
          const { selected, measured, late } =
            event.result.diagnostics.workers[this.network.phase];
          this.trace.push({ k: "late", r: 1, a: late });
          this.trace.push({
            k: "silent",
            r: 1,
            a: event.result.diagnostics.errors.length,
          });
          this.trace.push({ k: "workers", r: selected, a: measured });
          this.trace.push({
            k: "warm",
            r: 1,
            a: event.result[this.network.phase]!.warmupWindowCount,
          });
        }
        const limit = dataLimit[this.network.phase];
        if (counting === "server") {
          this.trace.push({
            k: "rate",
            r: 1,
            p: phase,
            a: Math.round(event.result[phase]!.bitsPerSecond),
          });
        }
        const fallback = download
          ? diagnostics.downloadCountingFallback
          : diagnostics.uploadCountingFallback;
        if (fallback) {
          this.trace.push({
            k: "receipt-fallback",
            r: fallback.status ?? 0,
            p: fallback.reason,
            a: fallback.atMs,
          });
        }
        this.trace.push({
          k: "diagnostics",
          a:
            (download
              ? diagnostics.downloadReceiptsStartMs
              : diagnostics.uploadReceiptsStartMs) ?? 0,
          r: 1,
          ps: [
            stopReason[phase] ?? "missing",
            counting,
            ...(restricted ? ["restricted"] : []),
            ...(limit.reached ? ["limit"] : []),
            ...(limit.measuredFromWarmup ? ["warmup"] : []),
          ],
        });
      }
    }
    switch (event.type) {
      case "start":
        this.runIds.set(event.runId, this.calling);
        this.trace.push({ k: "start", r: this.calling });
        return;
      case "phase-complete":
        this.trace.push({
          k: event.type,
          r: this.currentRun(),
          p: event.phase,
          a: event.result ? 0 : 1,
        });
        return;
      case "phase-start":
      case "phase-reset":
        this.trace.push({ k: event.type, r: this.currentRun(), p: event.phase });
        return;
      case "sample":
        if (this.network) this.sampledBytes += event.sample.bytes;
        if (this.network?.receipts)
          this.trace.push({
            k: "duration",
            p: event.sample.phase,
            r: 1,
            a: event.sample.durationMs,
          });
        this.trace.push({
          k: "sample",
          r: this.currentRun(),
          p: event.sample.phase,
          a: this.sampledBytes,
        });
        return;
      case "window":
        this.trace.push({ k: "window", r: this.currentRun(), p: event.window.phase });
        return;
      case "latency-sample":
        this.trace.push({
          k: "latency-sample",
          a: this.network ? event.sample.latencyMs : 0,
          r: this.currentRun(),
          p: event.sample.phase === "idle" ? "idle-latency" : event.sample.phase,
        });
        return;
      case "result":
        this.trace.push({
          k: "result",
          r: this.currentRun(),
          p: "complete",
          ps: [
            ...(event.result.latency.idle ? ["idle-latency"] : []),
            ...(event.result.download ? ["download"] : []),
            ...(event.result.upload ? ["upload"] : []),
          ],
        });
        return;
      case "error":
        if (event.error.code === "target-unreachable")
          this.trace.push({ k: event.error.code, r: this.currentRun() });
        this.trace.push({
          k: "error",
          r: this.currentRun(),
          p: this.engine.getState().status,
        });
        return;
      default:
        return;
    }
  }

  call(selection: Selection): Promise<void> {
    this.runCalls += 1;
    const r = this.runCalls;
    const ps = selection === "invalid" ? ["invalid"] : selection;
    this.trace.push({ k: "call", r, ps });
    // Names the run for "start" and for failSelection's error, which carry no runId.
    this.calling = r;
    return this.engine
      .run({ selection: { phases: selection === "invalid" ? [] : selection } })
      .then(
        (outcome) => {
          const completed = outcome.ok ? null : outcome.partial?.completedPhases;
          this.trace.push({
            k: "returned",
            r,
            p: outcome.ok
              ? "complete"
              : outcome.error.code === "aborted"
                ? "aborted"
                : "error",
            ps: [
              ...(completed?.idleLatency ? ["idle-latency"] : []),
              ...(completed?.download ? ["download"] : []),
              ...(completed?.upload ? ["upload"] : []),
            ],
          });
        },
        (error: unknown) => {
          const code = (error as { code?: string }).code;
          this.trace.push({ k: code === "run-active" ? "rejected" : "threw", r });
        },
      );
  }

  /** The recorded trace, headed by the EngineRun constants it is checked under. */
  finish(): NonNullable<TaskMeta["trace"]> {
    const constants = {
      MaxCalls: this.runCalls,
      Blocked: this.network?.blocked ?? [],
      Budget: this.network?.budget ?? 0,
      Mixed: this.network?.mixed ? 1 : 0,
      CeilingMB: this.network?.burst ?? 0,
      RunBudgetMs: this.network?.runBudgetMs ?? 0,
      IdleRttMs: this.network?.idleRttMs ?? 0,
      IdleMinMs: this.network?.idleMinMs ?? 0,
      FirstByteMs: this.network?.firstByteMs ?? 0,
      DispatchMs: this.network?.dispatchMs ?? 0,
      Silent: this.network?.silent ? 1 : 0,
      SilentUpload: this.network?.silent && this.network.phase === "upload" ? 1 : 0,
      Warmup: this.network?.receipts ? 1 : (this.network?.warmup ?? 0),
      WorkerFailures: this.network?.workerFailures ? 1 : 0,
      MinimumMs: this.network?.minimum ?? 500,
      ReceiptShape: this.network?.receipts ?? 0,
      ReceiptPhase: this.network?.phase ?? "upload",
      SkipIdle: this.network?.skipIdle ? 1 : 0,
      Stream: this.network?.stream ? 1 : 0,
      Trickle: this.network?.trickle ?? [],
      TrickleBytes:
        this.network?.trickleBytes ?? (this.network?.burst ? 10_000_000 : 1),
      StreamFailures: this.network?.streamFailures ? 1 : 0,
      ReceiptUnit: this.network ? receiptUnit(this.network) : 1,
      AnsweredMs: this.network?.answered?.[0] ?? 0,
      AnsweredBytes: this.network?.answered?.[1] ?? 0,
      // Tenths of a millisecond; a large value when receipts carry no server RTT.
      ServerRttTenths:
        this.network?.serverRttMs === undefined
          ? 1_000_000
          : Math.round(this.network.serverRttMs * 10),
      ReceiptErrors: this.network?.errors ?? [],
      PutStatus: this.network?.put ?? 204,
      FetchChoices: [this.caps.fetch],
      XhrChoices: [this.caps.xhr],
      FallbackChoices: [this.caps.fallback],
    };
    return [{ constants }, ...this.trace];
  }

  stop(): void {
    this.trace.push({ k: "stop" });
    this.engine.stop();
  }

  /** The latest adapter call for `p` (or the given earlier one). */
  private find(p: Phase, a?: number, r?: number): AdapterCall {
    const call = [...this.calls]
      .reverse()
      .find(
        (item) =>
          item.p === p &&
          (a === undefined || item.a === a) &&
          (r === undefined || item.r === r),
      );
    if (!call) {
      throw new Error(`no adapter call for ${p}`);
    }
    return call;
  }

  /** The transfer worked, but the direction has no reliable rate. */
  async unmeasured(p: "download" | "upload"): Promise<void> {
    const call = this.find(p);
    const signal = new AbortController().signal;
    const value = await synthetic.runPhase({ ...call.phase!, signal, emit: quietSink });
    this.trace.push({ k: "unmeasured", r: call.r, p, a: call.a });
    call.resolve({ ...value, unmeasured: "no-reliable-count" } as never);
    await settle();
  }

  async ok(p: Phase): Promise<void> {
    const call = this.find(p);
    const signal = new AbortController().signal;
    const value = call.idle
      ? await synthetic.runIdleLatency({ ...call.idle, signal, emit: () => {} })
      : await synthetic.runPhase({ ...call.phase!, signal, emit: quietSink });
    this.trace.push({ k: "ok", r: call.r, p, a: call.a });
    call.resolve(value as never);
    await settle();
  }

  async fail(p: Phase, withPartial = false): Promise<void> {
    const call = this.find(p);
    const signal = new AbortController().signal;
    const error = withPartial
      ? new PartialThroughputPhaseError(
          "failed with data",
          await synthetic.runPhase({ ...call.phase!, signal, emit: quietSink }),
        )
      : new Error(`${p} failed`);
    this.trace.push({
      k: withPartial ? "fail-partial" : "fail",
      r: call.r,
      p,
      a: call.a,
    });
    call.reject(error);
    await settle();
  }

  /** Call every callback the adapter call got, as an adapter reporting progress. */
  emit(p: Phase, a?: number, r?: number): void {
    const call = this.find(p, a, r);
    const at = { r: call.r, p, a: call.a };
    if (call.idle) {
      this.trace.push({ k: "emit-latency", ...at });
      call.idle.emit({
        phase: "idle",
        startedAtMs: 0,
        endedAtMs: 1,
        latencyMs: 1,
        ok: true,
      });
      return;
    }
    const { emit, phase } = call.phase!;
    this.trace.push({ k: "emit-sample", ...at });
    emit.sample({
      phase,
      startedAtMs: 0,
      endedAtMs: 1,
      durationMs: 1,
      bytes: 1,
      bitsPerSecond: 8,
      warmup: false,
      workerBreakdown: [],
    });
    this.trace.push({ k: "emit-window", ...at });
    emit.window({
      phase,
      index: 0,
      sampleCount: 1,
      startedAtMs: 0,
      endedAtMs: 1,
      averageBitsPerSecond: 8,
      sampleIndexes: [0],
      warmup: false,
    });
    this.trace.push({ k: "emit-latency", ...at });
    emit.latency({ phase, startedAtMs: 0, endedAtMs: 1, latencyMs: 1, ok: true });
  }
}

type Scenario = (rec: EngineRecorder) => Promise<void>;

const ALL: Phase[] = ["idle-latency", "download", "upload"];

const scenarios: Record<string, [Caps, Scenario]> = {
  "full run with in-flight samples": [
    {},
    async (rec) => {
      rec.call(ALL);
      await settle();
      rec.emit("idle-latency");
      await rec.ok("idle-latency");
      rec.emit("idle-latency");
      rec.emit("download");
      await rec.ok("download");
      rec.emit("upload");
      await rec.ok("upload");
    },
  ],
  "late emits from finished phases are dropped": [
    {},
    async (rec) => {
      rec.call(["download", "upload"]);
      await settle();
      await rec.ok("download");
      rec.emit("download");
      await rec.fail("upload");
      rec.emit("upload", 1);
      rec.emit("upload", 2);
      await rec.ok("upload");
      rec.emit("upload", 2);
    },
  ],
  "upload fallback, then later runs start on xhr": [
    {},
    async (rec) => {
      rec.call(["upload"]);
      await settle();
      await rec.fail("upload");
      await rec.ok("upload");
      rec.call(["upload"]);
      await settle();
      await rec.fail("upload");
    },
  ],
  "failed xhr retry leaves later runs on fetch": [
    {},
    async (rec) => {
      rec.call(["upload"]);
      await settle();
      await rec.fail("upload");
      await rec.fail("upload");
      rec.call(["upload"]);
      await settle();
      // Fails once, then succeeds: run 2 starts on fetch and falls back again.
      await rec.fail("upload");
      await rec.ok("upload");
    },
  ],
  "stop during the fetch upload blocks the fallback": [
    {},
    async (rec) => {
      rec.call(["download", "upload"]);
      await settle();
      await rec.ok("download");
      rec.stop();
      await rec.fail("upload", true);
    },
  ],
  "stop during download keeps completed phases": [
    {},
    async (rec) => {
      rec.call(ALL);
      await settle();
      await rec.ok("idle-latency");
      rec.stop();
      rec.stop();
      await rec.fail("download");
      rec.stop();
    },
  ],
  "stopped adapter that still succeeds": [
    {},
    async (rec) => {
      rec.call(["download", "upload"]);
      await settle();
      rec.stop();
      await rec.ok("download");
    },
  ],
  "stopped upload adapter that still succeeds": [
    {},
    async (rec) => {
      rec.call(["upload"]);
      await settle();
      rec.stop();
      await rec.ok("upload");
    },
  ],
  "a returned run's callbacks during the next run are dropped": [
    {},
    async (rec) => {
      rec.call(["download"]);
      await settle();
      await rec.ok("download");
      rec.call(["download"]);
      await settle();
      rec.emit("download", 1, 1);
      rec.emit("download");
      await rec.ok("download");
    },
  ],
  "stop from the start listener": [
    {},
    async (rec) => {
      rec.engine.on("start", () => rec.stop());
      rec.call(ALL);
      await settle();
    },
  ],
  "stop from the finalize listener": [
    {},
    async (rec) => {
      rec.engine.on("phase-start", (event) => {
        if (event.phase === "finalize") {
          rec.stop();
        }
      });
      rec.call(["download"]);
      await settle();
      await rec.ok("download");
    },
  ],
  "run() while a run is active is rejected": [
    {},
    async (rec) => {
      rec.call(["download"]);
      await settle();
      rec.call(["upload"]);
      await settle();
      await rec.ok("download");
      rec.call(["download"]);
      await settle();
      await rec.ok("download");
    },
  ],
  "stop the run started from the result listener": [
    {},
    async (rec) => {
      let rerun = true;
      rec.engine.on("result", () => {
        if (rerun) {
          rerun = false;
          rec.call(["download"]);
        }
      });
      rec.call(["download"]);
      await settle();
      await rec.ok("download");
      // The engine must already track the second run, or stop() misses it.
      rec.stop();
      await rec.ok("download");
    },
  ],
  "next run started from the result listener": [
    {},
    async (rec) => {
      let rerun = true;
      rec.engine.on("result", () => {
        if (rerun) {
          rerun = false;
          rec.call(["download"]);
        }
      });
      rec.call(["download"]);
      await settle();
      await rec.ok("download");
      await rec.ok("download");
    },
  ],
  "invalid selection, then a valid run": [
    {},
    async (rec) => {
      rec.call("invalid");
      await settle();
      rec.call(["idle-latency"]);
      await settle();
      await rec.fail("idle-latency");
    },
  ],
  "download fails with partial data": [
    {},
    async (rec) => {
      rec.call(ALL);
      await settle();
      await rec.ok("idle-latency");
      await rec.fail("download", true);
    },
  ],
  "an unmeasured download keeps the upload": [
    {},
    async (rec) => {
      rec.call(ALL);
      await settle();
      await rec.ok("idle-latency");
      await rec.unmeasured("download");
      await rec.ok("upload");
    },
  ],
  "an unmeasured upload keeps the download and isn't retried over xhr": [
    {},
    async (rec) => {
      rec.call(["download", "upload"]);
      await settle();
      await rec.ok("download");
      await rec.unmeasured("upload");
    },
  ],
  "a run that measured no direction fails": [
    {},
    async (rec) => {
      rec.call(ALL);
      await settle();
      await rec.ok("idle-latency");
      await rec.unmeasured("download");
      await rec.unmeasured("upload");
    },
  ],
  "a stopped run's partial result leaves out an unmeasured download": [
    {},
    async (rec) => {
      rec.call(ALL);
      await settle();
      await rec.ok("idle-latency");
      await rec.unmeasured("download");
      rec.stop();
      await rec.fail("upload", true);
    },
  ],
  "no fetch upload streaming starts on xhr": [
    { fetch: false },
    async (rec) => {
      rec.call(["upload"]);
      await settle();
      await rec.fail("upload");
    },
  ],
  "no xhr upload means no fallback": [
    { xhr: false },
    async (rec) => {
      rec.call(["upload"]);
      await settle();
      await rec.fail("upload");
    },
  ],
  "fallback disabled": [
    { fallback: false },
    async (rec) => {
      rec.call(["upload"]);
      await settle();
      await rec.fail("upload");
    },
  ],
  "no upload transport at all": [
    { fetch: false, xhr: false },
    async (rec) => {
      rec.call(["download", "upload"]);
      await settle();
      rec.call(["download"]);
      await settle();
      await rec.ok("download");
    },
  ],
};

describe("engine traces", () => {
  for (const [name, [caps, scenario]] of Object.entries(scenarios)) {
    it(name, async ({ task }) => {
      const rec = new EngineRecorder(caps);
      await scenario(rec);
      await settle();
      task.meta.trace = rec.finish();
    });
  }
});

interface Network {
  phase: "download" | "upload";
  budget: number;
  mixed?: boolean;
  /** Automatic ceiling in MB with 10 MB per worker at startup. */
  burst?: number;
  runBudgetMs?: number;
  blocked?: string[];
  idleRttMs?: number;
  /** Three idle requests: the first takes this long, the other two idleRttMs. */
  idleMinMs?: number;
  /** The server's TCP min RTT in download receipts (`minRttMs`); a proxy in front makes it tiny. */
  serverRttMs?: number;
  /** Run without idle latency, so the browser RTT is unknown. */
  skipIdle?: boolean;
  firstByteMs?: number;
  dispatchMs?: number;
  silent?: boolean;
  warmup?: number;
  workerFailures?: boolean;
  /** The first worker's upload request is answered [ms] after its first byte, with [bytes] of body. */
  answered?: [number, number];
  /** Streaming upload workers fail after their first byte; XHR workers don't. */
  streamFailures?: boolean;
  /**
   * Receipt script; 8 is flat receipts whose server registered no download,
   * 9 a server that answers 409: it can't count the test.
   */
  receipts?: 1 | 2 | 3 | 4 | 5 | 7 | 8 | 9;
  errors?: number[];
  minimum?: number;
  /** HTTP status of the PUT check; 0 drops the connection. Default 204. */
  put?: number;
  /**
   * The first worker reports 100 kB per 250 ms bin through the 2 s warmup,
   * then 250 kB: a line that rose since warmup.
   */
  stream?: boolean;
  /** Times (ms) at which the first worker sends one more report. */
  trickle?: number[];
  /** Bytes of each of those, when not a normal report. */
  trickleBytes?: number;
  /**
   * Bytes per receipt unit. Uploads default to 1 kB, so their receipts carry
   * more than one 250 kB block in all; downloads count single bytes.
   */
  unit?: number;
}

const receiptUnit = (network: Network) =>
  network.unit ?? (network.phase === "upload" ? 1000 : 1);

// Record browser inputs independently of the engine's
// samples and final byte total so the trace can check all three agree.
function stubNetwork(trace: TraceLine[], network: Network) {
  const id = (url: string) => new URL(url).hostname.split(".")[0]!;
  let bytes = 0;
  let polls = 0;
  let received = 0;
  let testId: string | null = null;
  let stalled = false;
  let idleRequests = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const target = new URL(url);
    if (init.method === "PUT") {
      const status = network.put ?? 204;
      trace.push({ k: "put", r: status, p: id(url) });
      if (status === 0) throw new TypeError("connection reset");
      return new Response(null, { status });
    }
    if (target.pathname === "/receipts") {
      if (network.receipts === 7 && polls === 4 && !stalled) {
        stalled = true;
        const start = performance.now();
        await new Promise((resolve) =>
          init.signal!.addEventListener("abort", resolve, { once: true }),
        );
        trace.push({
          k: "poll-timeout",
          r: 1,
          p: network.phase,
          a: performance.now() - start,
        });
        throw init.signal!.reason;
      }
      const i = ++polls;
      const p =
        testId && target.searchParams.get("cometTest") === testId
          ? network.phase
          : "invalid";
      // Keep the trend and tolerance cases below 5% dispersion at their
      // first decision. Shape 4 has a flat cumulative rate but swinging bins.
      const falling = [50, 58, 58, 55, 55, 52, 52];
      const swinging = [50, 70, 70, 30, 30];
      if (network.receipts === 2) received += falling[i - 1] ?? 55;
      else if (network.receipts === 3) received += 500 + 3 * i;
      else if (network.receipts === 4) received += swinging[i - 1] ?? 50;
      // Shape 5 counts in units of 10 kB, so its bins hold 1 MB and its rate
      // moves its edges. One extra unit early and a last receipt two units
      // short separate the rate from the first measured receipt (19.97
      // Mbit/s), the shifted window (20.00) and the clipped rate, whose end
      // stays on the last receipt (19.93).
      else if (network.receipts === 5 && i === 4) received += 51;
      else if (network.receipts === 5 && i === 17) received += 48;
      else received += 50;
      if (network.errors?.includes(i)) {
        trace.push({ k: "404", r: i, p });
        return new Response(null, { status: 404 });
      }
      if (network.receipts === 9) {
        trace.push({ k: "409", r: i, p });
        return Response.json({ uncounted: "shared-connection" }, { status: 409 });
      }
      const serverMs = 200 * i;
      const reported = received * receiptUnit(network);
      trace.push({ k: "receipt", r: serverMs, p, a: reported });
      // Only script 8's workers report responses, and its server registers none.
      return Response.json({
        bytes: reported,
        serverMs,
        nowMs: serverMs + 1,
        requests: 0,
        ...(network.serverRttMs !== undefined && { minRttMs: network.serverRttMs }),
      });
    }
    const idle = trace.some(({ k }) => k === "phase-start");
    trace.push({ k: idle ? "idle" : "probe", r: 1, p: id(url) });
    if (network.blocked?.includes(id(url))) throw new TypeError("blocked");
    if (!idle && network.runBudgetMs) {
      // Parallel probes consume part of the 14,050 ms available at zero RTT.
      const probeMs = 14050 - network.runBudgetMs;
      await new Promise((resolve) => setTimeout(resolve, probeMs));
    }
    const idleMs =
      idle && network.idleMinMs && idleRequests++ === 0
        ? network.idleMinMs
        : network.idleRttMs;
    if (idle && idleMs) {
      await new Promise((resolve) => setTimeout(resolve, idleMs));
    }
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download" && command.type !== "start-upload")
          return;
        const { workerId, target } = command.job;
        if (network.receipts) {
          const id = new URL(target).searchParams.get("cometTest");
          testId ??= id;
          if (!id || id !== testId) trace.push({ k: "invalid-id" });
        }
        const method = command.type === "start-upload" && command.job.method;
        trace.push({
          k: "worker",
          r: 1,
          p: id(target),
          a: Number(workerId.split("-")[1]) + 1,
          ...(method && { ps: [method] }),
        });
        const ready = () => this.emit({ type: "ready", workerId });
        const send = (size = network.burst ? 10_000_000 : 1) => {
          if (!this.onmessage) return;
          const phase = network.phase;
          if (network.receipts === 8) this.emit({ type: "response", workerId });
          bytes += size;
          trace.push({ k: "bytes", r: 1, p: phase, a: bytes });
          this.emit({
            type: "bytes",
            phase,
            workerId,
            bytes: size,
            at: performance.now(),
          });
          if (network.workerFailures || (network.streamFailures && !method)) {
            this.emit({ type: "error", workerId, error: { message: "stream failed" } });
          }
        };
        if (network.silent && workerId.endsWith("-3")) {
          setTimeout(ready, 150);
          if (network.phase === "upload" && !network.idleRttMs)
            setTimeout(() => send(), 2710);
          return;
        }
        if (network.dispatchMs) setTimeout(ready, network.dispatchMs);
        else ready();
        if (network.firstByteMs) setTimeout(() => send(), network.firstByteMs);
        else send();
        if (workerId.endsWith("-0")) {
          for (const ms of network.trickle ?? [])
            setTimeout(() => send(network.trickleBytes), ms);
          if (network.answered) {
            const [ms, bytes] = network.answered;
            setTimeout(
              () => {
                trace.push({ k: "uploaded", r: 1, p: network.phase, a: bytes });
                this.emit({ type: "uploaded", workerId, bytes });
              },
              (network.firstByteMs ?? 0) + ms,
            );
          }
        }
        if (network.stream && workerId.endsWith("-0")) {
          // Mid-bin reports until the phase stops the worker.
          const start = performance.now();
          const report = () => {
            if (!this.onmessage) return;
            const elapsed = performance.now() - start;
            const size = elapsed < 2000 ? 100_000 : 250_000;
            bytes += size;
            trace.push({ k: "bytes", r: 1, p: network.phase, a: bytes });
            this.emit({
              type: "bytes",
              phase: network.phase,
              workerId,
              bytes: size,
              at: performance.now(),
            });
            setTimeout(report, 250);
          };
          setTimeout(report, 125);
        }
      }
      private emit(data: WorkerEvent) {
        this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
      }
      terminate() {}
    },
  );
}

const networks: Record<string, Network> = {
  "an HTTP/1.1 origin takes the fourth upload worker and uses XHR with receipts": {
    phase: "upload",
    budget: 100_000_000,
    mixed: true,
    receipts: 1,
  },
  "a refused PUT check moves every XHR worker to POST": {
    phase: "upload",
    budget: 100_000_000,
    mixed: true,
    receipts: 1,
    put: 405,
  },
  "a dropped PUT check moves every XHR worker to POST": {
    phase: "upload",
    budget: 100_000_000,
    mixed: true,
    receipts: 1,
    put: 0,
  },
  "a fast download scales its automatic cap from warmup": {
    phase: "download",
    budget: 1_000_000_000,
    warmup: 1,
    burst: 10_000,
    trickle: [150],
  },
  "the operator ceiling bounds the warmup allowance": {
    phase: "download",
    budget: 1_000_000_000,
    warmup: 1,
    burst: 2000,
    trickle: [150],
  },
  "a late upload still contributes after the wait": {
    phase: "upload",
    budget: 5,
    answered: [1000, 1_000_000],
    silent: true,
  },
  "a distant upload gets twelve round trips from dispatch": {
    phase: "upload",
    budget: 5,
    answered: [1000, 1_000_000],
    silent: true,
    idleRttMs: 250,
    trickle: [3600],
  },
  "a stalled download gets one second from dispatch": {
    phase: "download",
    budget: 5,
    silent: true,
    trickle: [1250],
  },
  "a distant download gets eight round trips from dispatch": {
    phase: "download",
    budget: 5,
    silent: true,
    idleRttMs: 200,
    trickle: [2100],
  },
  "the absolute ceiling reports a late upload from warmup": {
    phase: "upload",
    budget: 5,
    answered: [100, 1_000_000],
    firstByteMs: 11800,
    idleRttMs: 600,
    warmup: 3,
  },
  "worker startup leaves the first request its full deadline": {
    phase: "upload",
    budget: 5,
    answered: [200, 1_000_000],
    dispatchMs: 300,
    firstByteMs: 350,
  },
  "a slow upload without receipts or answers reports no rate": {
    phase: "upload",
    budget: 5,
  },
  "three initial 404s precede a valid receipt": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    firstByteMs: 100,
    errors: [1, 2, 3],
  },
  "an upload without a first receipt fails at the startup deadline": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    errors: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  },
  // Two-kB units: the four receipts before the stall carry over one block.
  "an upload without receipts whose answered requests show a fast line counts in the browser":
    {
      phase: "upload",
      budget: 100_000_000,
      receipts: 1,
      errors: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      answered: [1000, 1_000_000],
      trickle: [3800],
    },
  "a stalled poll gets three two-second timeouts": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 7,
    unit: 2000,
  },
  "a stalled poll gets three timeouts of six idle round trips": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 7,
    idleRttMs: 400,
    unit: 2000,
    trickle: [9000],
  },
  "eight idle RTTs allow a late first receipt": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    idleRttMs: 600,
    errors: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  },
  "minimum measured time delays a flat upload": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    minimum: 5000,
  },
  "flat receipts stop 4.5 seconds after the first byte": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
  },
  "an upload whose receipts carry under one block reports no rate": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    unit: 1,
  },
  "falling receipts stay latched through a flat tail": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 2,
  },
  "variable receipts cannot stop on a flat average": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 4,
  },
  // The ramp delivers 1,648,500 bytes before the time cap, under one block a
  // bin in 100-byte units. Its bins vary by less than 5%, so only the
  // cumulative tolerance keeps it running.
  "rising receipts run to the cap": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 3,
    unit: 100,
  },
  "the run budget precedes stability and ends the rate on the last receipt": {
    phase: "upload",
    budget: 100_000_000,
    runBudgetMs: 4500,
    minimum: 2000,
    receipts: 5,
    unit: 10_000,
  },
  "three consecutive receipt errors fail an upload with one measured bin": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    errors: [2, 3, 5, 6, 7],
  },
  // 250 kB a bin, but the two receipts carried only 100 kB.
  "an upload whose receipts carried under one block before they gave out fails": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    unit: 2000,
    errors: [3, 4, 5],
    trickle: [1700],
  },
  "successful receipts reset the error streak": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    errors: [2, 3, 5, 6],
  },
  "download receipts stop 4.5 seconds after the first byte": {
    phase: "download",
    budget: 5000,
    receipts: 1,
    idleRttMs: 40,
  },
  "a download the server never registered selects the worker timeline": {
    phase: "download",
    budget: 100_000_000,
    receipts: 8,
    idleRttMs: 40,
    trickle: [2000],
    trickleBytes: 5_000_000,
  },
  "a server that can't count the download selects the worker timeline": {
    phase: "download",
    budget: 100_000_000,
    receipts: 9,
    idleRttMs: 40,
    trickle: [2000],
    trickleBytes: 5_000_000,
  },
  "a slow download whose server can't count it fails": {
    phase: "download",
    budget: 5000,
    receipts: 9,
    idleRttMs: 40,
    trickle: [2000, 6000],
  },
  "a download without idle latency counts in the browser": {
    phase: "download",
    budget: 100_000_000,
    receipts: 1,
    skipIdle: true,
    trickle: [2000],
    trickleBytes: 5_000_000,
  },
  "a download whose connections all stall after warmup fails": {
    phase: "download",
    budget: 5000,
    receipts: 1,
    skipIdle: true,
  },
  "a proxied server is detected from its round-trip time": {
    phase: "download",
    budget: 100_000_000,
    receipts: 1,
    idleRttMs: 40,
    serverRttMs: 0.2,
    trickle: [2000],
    trickleBytes: 5_000_000,
  },
  "a proxy is suspected against the median idle RTT when the fastest probe took 36 ms":
    {
      phase: "download",
      budget: 100_000_000,
      receipts: 1,
      idleRttMs: 50,
      idleMinMs: 40,
      serverRttMs: 10,
      trickle: [2000],
      trickleBytes: 5_000_000,
    },
  // The median finds a server 10 ms away; the 30 ms minimum would not.
  "a server beside a fast probe counts a slow download in the browser as a short path":
    {
      phase: "download",
      budget: 5000,
      receipts: 1,
      idleRttMs: 45,
      idleMinMs: 30,
      serverRttMs: 10,
      trickle: [2000, 6000],
    },
  "three consecutive download receipt errors select the worker timeline": {
    phase: "download",
    budget: 100_000_000,
    receipts: 1,
    idleRttMs: 40,
    errors: [2, 3, 5, 6, 7],
    trickle: [2000],
    trickleBytes: 5_000_000,
  },
  "workers skip the blocked origin after idle latency": {
    phase: "download",
    budget: 4,
    blocked: ["b"],
  },
  "all data origins blocked before idle latency": {
    phase: "download",
    budget: 4,
    blocked: ["a", "b", "c"],
  },
  "blocked latency falls back to the first reachable download": {
    phase: "download",
    budget: 4,
    blocked: ["a", "l"],
  },
  "upload reaches its cap during warmup": { phase: "upload", budget: 2, warmup: 2 },
  "a rate that rose since warmup extends the phase until its mean holds": {
    phase: "download",
    budget: 100_000_000,
    stream: true,
  },
  // Socket buffers make a browser's upload counts rise and fall on any line.
  "an upload counted in the browser ends at its cap though its rate rose": {
    phase: "upload",
    budget: 100_000_000,
    stream: true,
  },
  "failed streams with receipts retry over XHR": {
    phase: "upload",
    budget: 100_000_000,
    receipts: 1,
    streamFailures: true,
  },
  // Receipts can't decide an upload before its workers' failures do.
  "failed streams retry over XHR before a server that can't count them fails the upload":
    {
      phase: "upload",
      budget: 100_000_000,
      receipts: 9,
      streamFailures: true,
    },
  "failed streams cannot retry after exhausting the upload budget": {
    phase: "upload",
    budget: 4,
    workerFailures: true,
  },
  "first data arrives inside the scaled deadline": {
    phase: "download",
    budget: 5,
    idleRttMs: 20,
    firstByteMs: 350,
  },
  "the watchdog expires after twenty idle RTTs": {
    phase: "download",
    budget: 5,
    idleRttMs: 20,
    firstByteMs: 450,
  },
};

for (const [name, network] of Object.entries(networks)) {
  it(name, async ({ task }) => {
    vi.useFakeTimers();
    try {
      const rec = new EngineRecorder({}, network);
      const run = rec.call(
        network.skipIdle ? [network.phase] : ["idle-latency", network.phase],
      );
      await vi.runAllTimersAsync();
      await run;
      task.meta.trace = rec.finish();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
}
