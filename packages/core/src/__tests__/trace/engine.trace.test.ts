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
      { constants: Record<string, number | number[] | boolean[] | string[]> },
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
      const origins = network.seventeen
        ? "abcdefghijkmnopqr"
        : network.burst
          ? "abcdefghi"
          : "abc";
      const urls = [...origins].map((id) => `https://${id}.test/data`);
      const probeCap = network.receipts
        ? 5500
        : 6 * Math.max(500, 2 * (network.idleRttMs ?? 0));
      const phase = {
        ...(network.burst ? { maxDurationMs: probeCap } : {}),
        maxBytes: network.budget,
        firstByteTimeoutMs: 100,
        ...(network.fixed ? { workers: 9 } : {}),
      };
      config.targets = { download: urls, upload: urls, latency: "https://l.test/ping" };
      if (network.receipts) config.targets.uploadReceipts = "https://l.test/receipts";
      config.test = {
        selection: { loadedLatency: false },
        download: phase,
        upload: phase,
        latency: { idleRequests: 1, timeoutMs: network.probeMs ? 2500 : 15000 },
        sampling: network.receipts
          ? {
              warmupMs: (network.warmup ?? 1) * 500,
              capMs: network.burst ? probeCap : 3500,
              minMeasuredMs: network.minimum ?? 500,
            }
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
      if (network.burst && !network.receipts)
        config.test.sampling = {
          intervalMs: 500,
          warmupMs: (network.warmup ?? 3) * 500,
          capMs: probeCap,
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

  private logEvent(event: SpeedTestEvent): void {
    if (this.network) {
      if (event.type === "phase-start") this.phaseStarted = performance.now();
      if (event.type === "phase-complete") {
        const bytes =
          event.phase === "idle-latency" ? 0 : event.result.bytesTransferred;
        this.trace.push({
          k: bytes >= this.network.budget ? "limit" : "ok",
          r: 1,
          p: event.phase,
          a: bytes,
        });
      }
      if (
        event.type === "phase-reset" ||
        (event.type === "error" && event.error.phase)
      ) {
        const p = event.type === "phase-reset" ? event.phase : event.error.phase!;
        this.trace.push({ k: "fail", r: 1, p, a: this.sampledBytes });
        this.trace.push({
          k: "elapsed",
          r: 1,
          p,
          a: performance.now() - this.phaseStarted,
        });
      }
      if (event.type === "result") {
        const { restricted, dataLimit, stopReason, uploadCounting } =
          event.result.diagnostics;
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
        if (this.network.burst) {
          const { start, final, steps } =
            event.result.diagnostics.connections[this.network.phase];
          this.trace.push({ k: "pool", r: start, a: final });
          if (final > start && !this.network.receipts)
            this.trace.push({
              k: "warm",
              r: 1,
              a: event.result[this.network.phase]!.warmupWindowCount,
            });
          for (const step of steps)
            this.trace.push({ k: "add", r: step.atMs, a: step.count });
        }
        const limit = dataLimit[this.network.phase];
        if (uploadCounting === "server") {
          this.trace.push({
            k: "rate",
            r: 1,
            p: "upload",
            a: Math.round(event.result.upload!.bitsPerSecond),
          });
        }
        const fallback = event.result.diagnostics.uploadCountingFallback;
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
          a: event.result.diagnostics.uploadReceiptsStartMs ?? 0,
          r: 1,
          ps: [
            stopReason[this.network.phase] ?? "missing",
            uploadCounting,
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
      case "phase-start":
      case "phase-complete":
      case "phase-reset":
        this.trace.push({ k: event.type, r: this.currentRun(), p: event.phase });
        return;
      case "sample":
        if (this.network?.stall && event.sample.endedAtMs - this.phaseStarted === 1000)
          vi.advanceTimersByTime(500);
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
        if (
          this.network?.stopAtProbe &&
          event.sample.endedAtMs - this.phaseStarted === 1000
        )
          this.stop();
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
        this.trace.push({ k: "result", r: this.currentRun(), p: "complete" });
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
      RunBudgetMs: this.network?.runBudgetMs ?? 0,
      Burst: this.network?.burst ?? 0,
      Seventeen: this.network?.seventeen ? 1 : 0,
      IsUpload: this.network?.phase === "upload" ? 1 : 0,
      ProbeMs: this.network?.probeMs ?? 0,
      FirstBurst: this.network?.firstBurst ?? this.network?.burst ?? 0,
      Fixed: this.network?.fixed ? 1 : 0,
      Stall: this.network?.stall ? 1 : 0,
      StopAtProbe: this.network?.stopAtProbe ? 1 : 0,
      IdleRttMs: this.network?.idleRttMs ?? 0,
      FirstByteMs: this.network?.firstByteMs ?? 0,
      DispatchMs: this.network?.dispatchMs ?? 0,
      Silent: this.network?.silent ? 1 : 0,
      SilentUpload: this.network?.silent && this.network.phase === "upload" ? 1 : 0,
      Warmup:
        this.network?.warmup ??
        (this.network?.receipts ? 1 : this.network?.burst ? 3 : 0),
      WorkerFailures: this.network?.workerFailures ? 1 : 0,
      MinimumMs: this.network?.minimum ?? 500,
      ReceiptShape: this.network?.receipts ?? 0,
      ReceiptErrors: this.network?.errors ?? [],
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
  runBudgetMs?: number;
  burst?: number;
  firstBurst?: number;
  seventeen?: boolean;
  probeMs?: number;
  fixed?: boolean;
  stall?: boolean;
  stopAtProbe?: boolean;
  blocked?: string[];
  idleRttMs?: number;
  firstByteMs?: number;
  dispatchMs?: number;
  silent?: boolean;
  warmup?: number;
  workerFailures?: boolean;
  receipts?: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  errors?: number[];
  minimum?: number;
}

// One initial burst per worker. Record browser inputs independently of the engine's
// samples and final byte total so the trace can check all three agree.
function stubNetwork(trace: TraceLine[], network: Network) {
  const id = (url: string) => new URL(url).hostname.split(".")[0]!;
  let bytes = 0;
  let startedAt: number | undefined;
  let probeAttempts = 0;
  let polls = 0;
  let received = 0;
  let testId: string | null = null;
  let stalled = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const target = new URL(url);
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
          p: "upload",
          a: performance.now() - start,
        });
        throw init.signal!.reason;
      }
      const i = ++polls;
      const p =
        testId && target.searchParams.get("cometTest") === testId
          ? "upload"
          : "invalid";
      // Keep the trend and tolerance cases below 5% dispersion at their
      // first decision. Shape 4 has a flat cumulative rate but swinging bins.
      const falling = [50, 58, 58, 55, 55, 52, 52];
      const swinging = [50, 70, 70, 30, 30];
      if (network.receipts === 2) received += falling[i - 1] ?? 55;
      else if (network.receipts === 3) received += 500 + 10 * i;
      else if (network.receipts === 4) received += swinging[i - 1] ?? 50;
      // A one-byte increase in the last bin distinguishes the clipped rate.
      else if (network.receipts === 5 && i === 11) received += 51;
      else if (network.receipts === 6) received += 1_250_000;
      else received += 50;
      if (network.errors?.includes(i)) {
        trace.push({ k: "404", r: i, p });
        return new Response(null, { status: 404 });
      }
      const serverMs = 200 * i;
      trace.push({ k: "receipt", r: serverMs, p, a: received });
      return Response.json({ bytes: received, serverMs, nowMs: serverMs + 1 });
    }
    const idle = trace.some(({ k }) => k === "phase-start");
    trace.push({ k: idle ? "idle" : "probe", r: 1, p: id(url) });
    if (!idle && network.probeMs) {
      if (id(url) === "a")
        await new Promise((resolve) => setTimeout(resolve, network.probeMs));
      if (
        id(url) === "b" &&
        (probeAttempts++ === 0 || network.blocked?.includes("b"))
      ) {
        const start = performance.now();
        await new Promise((resolve) =>
          init.signal!.addEventListener("abort", resolve, { once: true }),
        );
        trace.push({ k: "timeout", r: 1, p: "b", a: performance.now() - start });
        throw init.signal!.reason;
      }
    }
    if (network.blocked?.includes(id(url))) throw new TypeError("blocked");
    if (!idle && id(url) === "a" && network.runBudgetMs) {
      // The primary probe consumes part of the 14,050 ms available at zero RTT.
      const probeMs = 14050 - network.runBudgetMs;
      await new Promise((resolve) => setTimeout(resolve, probeMs));
    }
    if (idle && network.idleRttMs) {
      await new Promise((resolve) => setTimeout(resolve, network.idleRttMs));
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
        trace.push({
          k: "worker",
          r: 1,
          p: id(target),
          a: Number(workerId.split("-")[1]) + 1,
        });
        const ready = () => this.emit({ type: "ready", workerId });
        const send = (size: number) => {
          if (!this.onmessage) return;
          const phase = network.phase;
          bytes += size;
          trace.push({ k: "bytes", r: 1, p: phase, a: bytes });
          this.emit({
            type: "bytes",
            phase,
            workerId,
            bytes: size,
            at: performance.now(),
          });
          if (network.workerFailures) {
            this.emit({ type: "error", workerId, error: { message: "stream failed" } });
          }
        };
        if (network.silent && workerId.endsWith("-3")) {
          setTimeout(ready, 150);
          if (network.phase === "upload" && !network.idleRttMs)
            setTimeout(() => send(1), 2710);
          return;
        }
        if (network.dispatchMs) setTimeout(ready, network.dispatchMs);
        else ready();
        const burst = network.burst ?? 1;
        const first = network.firstBurst;
        startedAt ??= performance.now();
        if (network.firstByteMs) setTimeout(() => send(burst), network.firstByteMs);
        else if (first && first < burst && performance.now() === startedAt) {
          send(first);
          setTimeout(() => send(burst - first), 750);
        } else send(burst);
      }
      private emit(data: WorkerEvent) {
        this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
      }
      terminate() {}
    },
  );
}

const wide = {
  phase: "upload",
  budget: 100_000_000,
  firstBurst: 125_000,
  burst: 250_000,
} as const;

const uploadProbe = {
  phase: "upload",
  budget: 100_000_000,
  burst: 3_000_000,
  warmup: 4,
  receipts: 6,
  minimum: 1500,
} as const;

const networks: Record<string, Network> = {
  "a late upload still contributes after the wait": {
    phase: "upload",
    budget: 5,
    silent: true,
  },
  "a distant upload gets twelve round trips from dispatch": {
    phase: "upload",
    budget: 5,
    silent: true,
    idleRttMs: 250,
  },
  "a stalled download gets one second from dispatch": {
    phase: "download",
    budget: 5,
    silent: true,
  },
  "a distant download gets eight round trips from dispatch": {
    phase: "download",
    budget: 5,
    silent: true,
    idleRttMs: 200,
  },
  "slow receipts outweigh a fast send queue": { ...uploadProbe, receipts: 1 },
  "a full window of fast receipts adds a worker": uploadProbe,
  "receipt intervals starting in the first RTT are excluded": {
    ...uploadProbe,
    idleRttMs: 250,
  },
  "the absolute ceiling reports a late upload from warmup": {
    phase: "upload",
    budget: 5,
    firstByteMs: 11800,
    idleRttMs: 600,
    warmup: 3,
  },
  "worker startup leaves the first request its full deadline": {
    phase: "upload",
    budget: 5,
    dispatchMs: 300,
    firstByteMs: 350,
  },
  "three initial 404s precede a valid receipt": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    firstByteMs: 100,
    errors: [1, 2, 3],
  },
  "missing first receipt switches at the startup deadline": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    errors: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  },
  "a stalled poll gets two seconds": { phase: "upload", budget: 5000, receipts: 7 },
  "a stalled poll gets six idle round trips": {
    phase: "upload",
    budget: 5000,
    receipts: 7,
    idleRttMs: 600,
  },
  "eight idle RTTs allow a late first receipt": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    idleRttMs: 600,
    errors: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  },
  "add a ninth worker at 16 Mbit per second": wide,
  "the budget cannot fit another warmup and a full bin": { ...wide, runBudgetMs: 2500 },
  "keep eight workers below 16 Mbit per second": { ...wide, burst: 249_999 },
  "stop from the probe sample prevents expansion": { ...wide, stopAtProbe: true },
  "fixed workers start together": { ...wide, fixed: true },
  "a fast first tick must wait for the full second": { ...wide, firstBurst: 200_000 },
  "a long path requires more than the short path rate": {
    ...wide,
    idleRttMs: 200,
    burst: 500_000,
  },
  "ignore the first RTT of a large initial burst": {
    ...wide,
    idleRttMs: 200,
    firstBurst: 1_000_000,
    burst: 1_100_000,
  },
  "a fast long path can expand": { ...wide, idleRttMs: 200, burst: 1_171_875 },
  "downloads stay at eight on a satellite link": {
    ...wide,
    phase: "download",
    idleRttMs: 600,
    burst: 1_500_000,
  },
  "one step opens all seventeen origins": { ...wide, seventeen: true },
  "warmup ends at the first qualifying sample": { ...wide, warmup: 2 },
  "an upload at 400 ms expands on its first sample": {
    ...wide,
    idleRttMs: 400,
  },
  "an upload below 400 ms still needs the rate floor": {
    ...wide,
    idleRttMs: 399,
  },
  "a lost probe recovers without restriction": {
    phase: "download",
    budget: 5,
    probeMs: 25,
  },
  "a fast primary gives extra ports half a second": {
    phase: "download",
    budget: 5,
    probeMs: 25,
    blocked: ["b"],
  },
  "a distant primary gives extra ports four round trips": {
    phase: "download",
    budget: 5,
    probeMs: 200,
    blocked: ["b"],
  },
  "a failed primary preserves the configured timeout": {
    phase: "download",
    budget: 5,
    probeMs: 25,
    blocked: ["a", "b"],
  },
  "a stalled sample listener consumes the remaining warmup": { ...wide, stall: true },
  "every initial worker fails before expansion": {
    ...wide,
    burst: 1,
    firstBurst: 1,
    budget: 8,
    workerFailures: true,
  },
  "minimum measured time delays a flat upload": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    minimum: 1500,
  },
  "flat receipts stop after three measured bins": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
  },
  "falling receipts stay latched through a flat tail": {
    phase: "upload",
    budget: 5000,
    receipts: 2,
  },
  "variable receipts cannot stop on a flat average": {
    phase: "upload",
    budget: 5000,
    receipts: 4,
  },
  // The ramp delivers 6,900 bytes before the time cap.
  "rising receipts run to the cap": { phase: "upload", budget: 10000, receipts: 3 },
  "the run budget precedes stability and skips four receipt bins": {
    phase: "upload",
    budget: 5000,
    runBudgetMs: 3000,
    minimum: 2000,
    receipts: 5,
  },
  "three consecutive receipt errors select the worker timeline": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    errors: [2, 3, 5, 6, 7],
  },
  "successful receipts reset the error streak": {
    phase: "upload",
    budget: 5000,
    receipts: 1,
    errors: [2, 3, 5, 6],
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
      const run = rec.call(["idle-latency", network.phase]);
      await vi.runAllTimersAsync();
      await run;
      task.meta.trace = rec.finish();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
}
