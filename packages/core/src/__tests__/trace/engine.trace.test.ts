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
      { constants: Record<string, number | boolean[] | string[]> },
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
    private readonly blocked: string[] = [],
  ) {
    this.caps = { fetch, xhr, fallback };
    const config: RuntimeConfig = {
      targets: { download: "/d", upload: "/u", latency: "/l" },
      test: {
        latency: { enabled: false },
        upload: { transport: "auto", allowFallback: fallback },
        sampling: { samplesPerWindow: 1, measuredWindowCount: 1, warmupWindowCount: 0 },
      },
    };
    if (blocked.length) {
      config.targets.download = ["a", "b", "c"].map((id) => `https://${id}.test/d`);
      config.test!.download = { maxBytes: 4 };
      stubNetwork(this.trace, blocked);
    }
    this.engine = createTestSpeedTest(config, {
      ...(blocked.length ? {} : { measurementAdapter: this }),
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

  private logEvent(event: SpeedTestEvent): void {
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
        this.trace.push({ k: "sample", r: this.currentRun(), p: event.sample.phase });
        return;
      case "window":
        this.trace.push({ k: "window", r: this.currentRun(), p: event.window.phase });
        return;
      case "latency-sample":
        this.trace.push({
          k: "latency-sample",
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
      Blocked: this.blocked,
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

// Exercise the production probe and worker code at the browser API boundary.
// Each worker transfers one byte, so the fourth command ends the phase.
function stubNetwork(trace: TraceLine[], blocked: string[]) {
  const id = (url: string) => new URL(url).hostname.split(".")[0]!;
  vi.stubGlobal("fetch", async (url: string) => {
    trace.push({ k: "probe", r: 1, p: id(url) });
    if (blocked.includes(id(url))) throw new TypeError("blocked");
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
      postMessage(command: WorkerCommand) {
        if (command.type !== "start-download") return;
        const { workerId, target } = command.job;
        trace.push({
          k: "worker",
          r: 1,
          p: id(target),
          a: Number(workerId.split("-")[1]) + 1,
        });
        const data: WorkerEvent = {
          type: "bytes",
          phase: "download",
          workerId,
          bytes: 1,
          at: 0,
        };
        this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
      }
      terminate() {}
    },
  );
}

for (const { name, blocked } of [
  { name: "workers skip the blocked origin after idle latency", blocked: ["b"] },
  { name: "all origins blocked retains idle latency", blocked: ["a", "b", "c"] },
]) {
  it(name, async ({ task }) => {
    try {
      const rec = new EngineRecorder({}, blocked);
      await rec.call(["idle-latency", "download"]);
      task.meta.trace = rec.finish();
    } finally {
      vi.unstubAllGlobals();
    }
  });
}
