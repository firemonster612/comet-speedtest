// @vitest-environment jsdom
/**
 * Records traces of the real useSpeedTest hook, rendered by React 19 in
 * jsdom, for trace validation against formal/hook/HookTrace.tla. `pnpm formal`
 * and `pnpm formal:quick` run this file with vitest.trace.config.ts and read
 * each scenario's trace from `task.meta`.
 *
 * The hook gets its engines from the `createEngine` seam: real engines
 * (createTestSpeedTest) on a scripted adapter, each wrapped to log the calls
 * the hook makes on it. Every line is one of:
 * - an input from the host: mount, render, hide, show, unmount (an
 *   <Activity> and optional <StrictMode> around the component), a start() or
 *   stop() call;
 * - a call the hook makes on an engine: create, subscribe and unsubscribe,
 *   on and off, run, stop (user or disposed);
 * - an input from an engine: an event it dispatches (logged by a listener
 *   registered before the hook's), run() resolving or rejecting;
 * - an output of the hook: onStart, what start() returns, and the rendered
 *   view (state, result, error, partial, samples, latencySamples) after each
 *   act().
 * Runs are named by the start() call that made them; the recorder maps run
 * ids, samples and results back to that call.
 */
import {
  act,
  Activity,
  createElement,
  StrictMode,
  useEffect,
  type ActivityProps,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, it, type TaskMeta } from "vitest";

import { normalizeConfig } from "../../config";
import type { SpeedTestOptions } from "../../index";
import { useSpeedTest, type UseSpeedTestResult } from "../../react";
import type {
  RunOutcome,
  SpeedTestConfig,
  SpeedTestEngine,
  SpeedTestEvent,
  SpeedTestEventHandler,
  SpeedTestRunOptions,
} from "../../results/resultTypes";
import {
  createTestSpeedTest,
  type DeterministicPhaseAdapter,
  type IdleLatencyOptions,
  type PhaseOptions,
  SyntheticMeasurementAdapter,
} from "../../testing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TraceLine {
  k: string;
  e?: number;
  h?: number;
  p?: string;
  a?: number;
  ps?: number[];
}
type CreateEngine = (
  config: SpeedTestConfig,
  options: SpeedTestOptions,
) => SpeedTestEngine;
type EventType = SpeedTestEvent["type"];

const synthetic = new SyntheticMeasurementAdapter();
const quietSink = { sample() {}, window() {}, latency() {} };
const PHASES = ["download", "upload"] as const;
const LOGGED_EVENTS = [
  "start",
  "sample",
  "latency-sample",
  "phase-reset",
  "result",
  "error",
] as const satisfies readonly EventType[];

/** One runPhase call: its options and the promise the engine awaits. */
interface AdapterCall {
  options: PhaseOptions;
  resolve: (value: never) => void;
  reject: (error: unknown) => void;
}

class ScriptedAdapter implements DeterministicPhaseAdapter {
  readonly calls: AdapterCall[] = [];

  runIdleLatency(options: IdleLatencyOptions) {
    return synthetic.runIdleLatency(options);
  }

  runPhase(options: PhaseOptions) {
    return new Promise<never>((resolve, reject) => {
      this.calls.push({ options, resolve, reject });
    });
  }
}

/** Bumped on every host render, so an "e" config is a fresh copy each time. */
let renderStamp = 0;

/**
 * A config for each config id: "1", "2" normalized, "r1" a raw config, "e1" an
 * edited copy of a normalized config, re-made on every host render (#21).
 */
function configFor(id: string): SpeedTestConfig {
  const config = {
    targets: { download: `/download/${id}`, upload: `/upload/${id}` },
    test: {
      latency: { enabled: false, idleRequests: 0 },
      sampling: {
        intervalMs: 500,
        samplesPerWindow: 1,
        measuredWindowCount: 1,
        warmupWindowCount: 0,
      },
      selection: { phases: ["download", "upload"], loadedLatency: false },
    },
  } satisfies SpeedTestConfig;
  if (id.startsWith("e")) {
    const normalized = normalizeConfig(config);
    return {
      ...normalized,
      diagnostics: { ...normalized.diagnostics, normalizedAt: String(renderStamp) },
    };
  }
  return id.startsWith("r") ? config : normalizeConfig(config);
}

function outcomeKind(outcome: RunOutcome): string {
  if (outcome.ok) {
    return "complete";
  }
  return outcome.error.code === "aborted" ? "aborted" : "error";
}

class HookRecorder {
  readonly trace: TraceLine[] = [];
  readonly adapter = new ScriptedAdapter();
  controller: UseSpeedTestResult | null = null;
  private readonly root: Root = createRoot(document.createElement("div"));
  private readonly factories = new Map<string, CreateEngine>();
  private readonly keys = new Set<string>();
  private label = "";
  private mode: "visible" | "hidden" = "visible";
  private mounted = false;
  private engines = 0;
  private starts = 0;
  /** The start() call each run(options) belongs to, by options identity. */
  private readonly startOf = new WeakMap<SpeedTestRunOptions, number>();
  private readonly runIds = new Map<string, number>();
  /** Which start() call produced each sample, result, error and partial. */
  private readonly owners = new WeakMap<object, number>();
  /** "on" lines not yet labelled with the run they were added for. */
  private unlabelled: TraceLine[] = [];
  private calling = 0;

  constructor(
    readonly strict: boolean,
    readonly auto: boolean,
  ) {
    for (const id of ["f", "g"]) {
      this.factories.set(id, (config, options) => this.createEngine(config, options));
    }
  }

  log(line: TraceLine): void {
    this.trace.push(line);
  }

  /** Props for a key "<config>/<baseUrl>/<createEngine>", fresh objects each time. */
  propsFor(label: string) {
    const [config = "1", base = "-", factory = "f"] = label.split("/");
    return {
      config: configFor(config),
      baseUrl: base === "-" ? undefined : `https://${base}.example.test/`,
      createEngine: this.factories.get(factory)!,
    };
  }

  private createEngine(config: SpeedTestConfig, options: SpeedTestOptions) {
    const engine = createTestSpeedTest(config, {
      ...options,
      measurementAdapter: this.adapter,
    });
    this.engines += 1;
    const e = this.engines;
    this.log({ k: "create", e });
    // Registered before the hook's listeners, so each event is logged first.
    for (const type of LOGGED_EVENTS) {
      engine.on(type, (event) => this.logEvent(e, engine, event));
    }
    const run = engine.run.bind(engine);
    const stop = engine.stop.bind(engine);
    const on = engine.on.bind(engine);
    const subscribe = engine.subscribe.bind(engine);
    engine.run = (runOptions) => {
      const h = (runOptions && this.startOf.get(runOptions)) ?? 0;
      for (const line of this.unlabelled) {
        line.h = h;
      }
      this.unlabelled = [];
      this.calling = h;
      this.log({ k: "run", e, h });
      const running = run(runOptions);
      running.then(
        (outcome) => {
          if (outcome.ok) {
            this.owners.set(outcome.result, h);
          } else {
            this.owners.set(outcome.error, h);
            if (outcome.partial) {
              this.owners.set(outcome.partial, h);
            }
          }
          const partial = !outcome.ok && outcome.partial ? 1 : 0;
          this.log({ k: "resolved", e, h, p: outcomeKind(outcome), a: partial });
        },
        () => this.log({ k: "rejected", e, h }),
      );
      return running;
    };
    engine.stop = (reason) => {
      this.log({ k: "stop", e, p: reason === undefined ? "user" : "disposed" });
      stop(reason);
    };
    engine.on = <T extends EventType>(type: T, handler: SpeedTestEventHandler<T>) => {
      const line = { k: "on", e, h: 0, p: type };
      this.log(line);
      this.unlabelled.push(line);
      const off = on(type, handler);
      return () => {
        this.log({ k: "off", e, h: line.h, p: type });
        off();
      };
    };
    engine.subscribe = (listener) => {
      this.log({ k: "subscribe", e });
      const unsubscribe = subscribe(listener);
      return () => {
        this.log({ k: "unsubscribe", e });
        unsubscribe();
      };
    };
    return engine;
  }

  private logEvent(e: number, engine: SpeedTestEngine, event: SpeedTestEvent): void {
    if (event.type === "start") {
      this.runIds.set(event.runId, this.calling);
      this.log({ k: "start", e, h: this.calling });
      return;
    }
    const h = this.runIds.get(engine.getState().runId ?? "") ?? -1;
    switch (event.type) {
      case "sample":
      case "latency-sample":
        this.owners.set(event.sample, h);
        this.log({ k: event.type, e, h, p: event.sample.phase });
        return;
      case "phase-reset":
        this.log({ k: event.type, e, h, p: event.phase });
        return;
      case "result":
        this.owners.set(event.result, h);
        this.log({ k: "result", e, h, p: "complete" });
        return;
      case "error":
        this.owners.set(event.error, h);
        this.log({
          k: "error",
          e,
          h,
          p: event.error.code === "aborted" ? "aborted" : "error",
        });
        return;
      default:
        return;
    }
  }

  private element(): ReturnType<typeof createElement> {
    // ActivityProps types children as a prop; createElement passes them after.
    const tree = createElement(
      Activity,
      { mode: this.mode } as ActivityProps,
      createElement(Harness, { rec: this, label: this.label }),
    );
    return this.strict ? createElement(StrictMode, null, tree) : tree;
  }

  /** Run `work` in act(), then read the view if the component is shown. */
  private async act(work: () => void): Promise<void> {
    await act(async () => work());
    if (this.mounted && this.mode === "visible") {
      this.observe();
    }
  }

  private observe(): void {
    const view = this.controller!;
    const owner = (item: object | null) => (item ? [this.owners.get(item) ?? -1] : []);
    const owners = (items: { phase: string }[], phase: string) => [
      ...new Set(
        items
          .filter((item) => item.phase === phase)
          .map((item) => this.owners.get(item) ?? -1),
      ),
    ];
    const run =
      view.state.runId === null ? 0 : (this.runIds.get(view.state.runId) ?? -1);
    this.log({ k: "state", h: run, p: view.state.status });
    this.log({ k: "view", p: "result", ps: owner(view.result) });
    this.log({ k: "view", p: "error", ps: owner(view.error) });
    this.log({ k: "view", p: "partial", ps: owner(view.partial) });
    for (const phase of PHASES) {
      this.log({ k: "samples", p: phase, ps: owners(view.samples, phase) });
    }
    for (const phase of PHASES) {
      this.log({ k: "latency", p: phase, ps: owners(view.latencySamples, phase) });
    }
  }

  async mount(label: string): Promise<void> {
    renderStamp += 1;
    this.label = label;
    this.keys.add(label);
    this.mounted = true;
    this.log({ k: "mount", p: label });
    await this.act(() => this.root.render(this.element()));
  }

  async render(label: string): Promise<void> {
    renderStamp += 1;
    this.label = label;
    this.keys.add(label);
    this.log({ k: "render", p: label });
    await this.act(() => this.root.render(this.element()));
  }

  async hide(): Promise<void> {
    this.mode = "hidden";
    this.log({ k: "hide" });
    await this.act(() => this.root.render(this.element()));
  }

  async show(): Promise<void> {
    this.mode = "visible";
    this.log({ k: "show" });
    await this.act(() => this.root.render(this.element()));
  }

  async unmount(): Promise<void> {
    this.mounted = false;
    this.log({ k: "unmount" });
    await this.act(() => this.root.unmount());
  }

  /** A start() call, from an event handler (`start`) or the component's effect. */
  startWith(start: UseSpeedTestResult["start"]): void {
    this.starts += 1;
    const h = this.starts;
    const options: SpeedTestRunOptions = {};
    this.startOf.set(options, h);
    this.log({ k: "call", h });
    start(options, (runId) =>
      this.log({ k: "onstart", h, a: this.runIds.get(runId) ?? -1 }),
    ).then(
      (outcome) =>
        this.log({ k: "returned", h, p: outcome ? outcomeKind(outcome) : "null" }),
      () => this.log({ k: "returned", h, p: "threw" }),
    );
  }

  async start(): Promise<void> {
    await this.act(() => this.startWith(this.controller!.start));
  }

  /** Calls a `start` the host kept from an earlier render. */
  async startKept(start: UseSpeedTestResult["start"]): Promise<void> {
    await this.act(() => this.startWith(start));
  }

  async stop(): Promise<void> {
    await this.act(() => {
      this.log({ k: "stop-call" });
      this.controller!.stop();
    });
  }

  /**
   * Adapter call `i`'s options and settlement, or nothing when the hook never
   * caused that call (a code patch can change that); the trace then shows it.
   */
  private call(i: number): AdapterCall | undefined {
    return this.adapter.calls[i];
  }

  /** The adapter reports a sample on call `i`. */
  async sample(i: number): Promise<void> {
    const options = this.call(i)?.options;
    await this.act(() =>
      options?.emit.sample({
        phase: options.phase,
        startedAtMs: 0,
        endedAtMs: 1,
        durationMs: 1,
        bytes: 1,
        bitsPerSecond: 8,
        warmup: false,
        workerBreakdown: [],
      }),
    );
  }

  /** The adapter reports a loaded-latency probe on call `i`. */
  async latency(i: number): Promise<void> {
    const options = this.call(i)?.options;
    await this.act(() =>
      options?.emit.latency({
        phase: options.phase,
        startedAtMs: 0,
        endedAtMs: 1,
        latencyMs: 1,
        ok: true,
      }),
    );
  }

  async ok(i: number): Promise<void> {
    const call = this.call(i);
    const signal = new AbortController().signal;
    const value =
      call && (await synthetic.runPhase({ ...call.options, signal, emit: quietSink }));
    await this.act(() => call?.resolve(value as never));
  }

  /** Call `i` fails: a dropped transfer, or one that saw the abort signal. */
  async fail(i: number): Promise<void> {
    await this.act(() => this.call(i)?.reject(new Error("transfer failed")));
  }

  /** The trace, headed by the HookRun constants it is checked under. */
  finish(): unknown[] {
    const constants = {
      MaxStarts: this.starts,
      MaxEngines: this.engines,
      Keys: [...this.keys],
      StrictChoices: [this.strict],
      AutoChoices: [this.auto],
    };
    return [{ constants }, ...this.trace];
  }
}

/** The component: the hook, plus a mount-effect start() when `rec.auto`. */
function Harness({ rec, label }: { rec: HookRecorder; label: string }) {
  const { config, baseUrl, createEngine } = rec.propsFor(label);
  const controller = useSpeedTest(config, {
    ...(baseUrl === undefined ? {} : { baseUrl }),
    createEngine,
  });
  rec.controller = controller;
  const { start } = controller;
  useEffect(() => {
    if (rec.auto) {
      rec.startWith(start);
    }
  }, [rec, start]);
  return null;
}

interface Options {
  strict?: boolean;
  auto?: boolean;
}
type Scenario = (rec: HookRecorder) => Promise<void>;

const A = "1/-/f";
const B = "2/-/f";

const scenarios: Record<string, [Options, Scenario]> = {
  "an edited normalized copy re-made each render keeps its engine": [
    {},
    async (rec) => {
      await rec.mount("e1/-/f");
      await rec.start();
      await rec.sample(0);
      await rec.render("e1/-/f");
      await rec.ok(0);
      await rec.ok(1);
    },
  ],
  "a start() kept from before a config change runs the new engine": [
    {},
    async (rec) => {
      await rec.mount(A);
      const kept = rec.controller!.start;
      await rec.render(B);
      await rec.startKept(kept);
      await rec.ok(0);
      await rec.ok(1);
    },
  ],
  "start on a new engine while the old run is still aborting": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.sample(0);
      await rec.render(B);
      await rec.start();
      await rec.sample(1);
      await rec.fail(0);
      await rec.ok(1);
      await rec.fail(2);
      await rec.fail(3);
    },
  ],
  "a run that completes, then one that fails": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.sample(0);
      await rec.latency(0);
      await rec.ok(0);
      await rec.sample(1);
      await rec.ok(1);
      await rec.start();
      await rec.sample(2);
      await rec.fail(2);
    },
  ],
  "start() during a run returns null": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.start();
      await rec.ok(0);
      await rec.ok(1);
    },
  ],
  "StrictMode mount-effect start waits for the disposed run": [
    { strict: true, auto: true },
    async (rec) => {
      await rec.mount(A);
      await rec.sample(0);
      await rec.fail(0);
      await rec.sample(1);
      await rec.ok(1);
      await rec.ok(2);
    },
  ],
  "stop() while the run waits for the engine": [
    { strict: true, auto: true },
    async (rec) => {
      await rec.mount(A);
      await rec.stop();
      await rec.fail(0);
      await rec.fail(1);
    },
  ],
  "a superseded waiting start returns null": [
    { strict: true, auto: true },
    async (rec) => {
      await rec.mount(A);
      await rec.unmount();
      await rec.fail(0);
    },
  ],
  "config change mid-run: the superseded run never writes": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.sample(0);
      await rec.render(B);
      await rec.sample(0);
      await rec.latency(0);
      await rec.fail(0);
      await rec.start();
      await rec.ok(1);
      // The fetch-stream upload fails, then its xhr retry: the run fails.
      await rec.fail(2);
      await rec.fail(3);
    },
  ],
  "a run disposed by hide settles while hidden": [
    { strict: true },
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.sample(0);
      await rec.hide();
      await rec.sample(0);
      await rec.fail(0);
      await rec.show();
      await rec.start();
      await rec.ok(1);
      await rec.ok(2);
    },
  ],
  "start waits for a run disposed by hide and show": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.hide();
      await rec.show();
      await rec.start();
      await rec.fail(0);
      await rec.ok(1);
      await rec.ok(2);
    },
  ],
  "unmount stops the run": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.sample(0);
      await rec.unmount();
      await rec.sample(0);
      await rec.fail(0);
    },
  ],
  "upload fallback drops the reset phase's samples": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.sample(0);
      await rec.latency(0);
      await rec.ok(0);
      await rec.sample(1);
      await rec.latency(1);
      await rec.fail(1);
      await rec.sample(2);
      await rec.ok(2);
    },
  ],
  "equal configs keep the engine; baseUrl, factory and config changes replace it": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.render(A);
      await rec.render("1/x/f");
      await rec.render("1/x/g");
      await rec.render("r1/x/g");
      await rec.render("r1/x/g");
      await rec.start();
      await rec.ok(0);
      await rec.ok(1);
      await rec.render("2/x/g");
    },
  ],
  "stop() mid-run, then the adapter still succeeds": [
    {},
    async (rec) => {
      await rec.mount(A);
      await rec.stop();
      await rec.start();
      await rec.stop();
      await rec.ok(0);
      await rec.stop();
    },
  ],
  "a hidden render with a new config, then show": [
    { strict: true },
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.hide();
      await rec.render(B);
      await rec.fail(0);
      await rec.show();
      await rec.start();
      await rec.ok(1);
      await rec.fail(2);
      await rec.fail(3);
    },
  ],
  "a finished run stays on screen across hide and show": [
    { strict: true },
    async (rec) => {
      await rec.mount(A);
      await rec.start();
      await rec.ok(0);
      await rec.ok(1);
      await rec.hide();
      await rec.show();
    },
  ],
};

describe("useSpeedTest traces", () => {
  for (const [name, [{ strict = false, auto = false }, scenario]] of Object.entries(
    scenarios,
  )) {
    it(name, async ({ task }) => {
      const rec = new HookRecorder(strict, auto);
      await scenario(rec);
      saveTrace(task.meta, rec.finish());
    });
  }
});

/** `task.meta.trace` is typed for the engine recorder's lines (engine.trace.test.ts). */
function saveTrace(meta: TaskMeta, trace: unknown[]): void {
  Object.assign(meta, { trace });
}
