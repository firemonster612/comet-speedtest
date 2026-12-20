import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isNormalizedConfig, type NormalizedSpeedTestConfig } from "../config";
import { createSpeedTest, type SpeedTestOptions } from "../index";
import type {
  LatencySample,
  PartialResult,
  RunOutcome,
  SpeedSample,
  SpeedTestConfig,
  SpeedTestError,
  SpeedTestEvent,
  SpeedTestEventHandler,
  SpeedTestResult,
  SpeedTestRunOptions,
  SpeedTestState,
} from "../results/resultTypes";

type SpeedTestEngineHandle = ReturnType<typeof createSpeedTest>;
type CreateEngine = (
  config: SpeedTestConfig,
  options: SpeedTestOptions,
) => SpeedTestEngineHandle;
/** The engine and everything it was built from. */
type EngineSlot = {
  engine: SpeedTestEngineHandle;
  configSignature: string;
  baseUrl: string | undefined;
  createEngine: CreateEngine;
};
type ActiveRun = { engine: SpeedTestEngineHandle; stopRequested: boolean };
/** An `engine.run()` call, which can outlive the hook run that made it. */
type EngineRun = { engine: SpeedTestEngineHandle; settled: Promise<void> };

const DISPOSED_REASON =
  "The speed test controller was disposed while the run was active.";

export interface UseSpeedTestResult {
  state: SpeedTestState;
  result: SpeedTestResult | null;
  error: SpeedTestError | null;
  partial: PartialResult | null;
  samples: SpeedSample[];
  /** Idle and loaded latency probes so far, for a live latency readout. */
  latencySamples: LatencySample[];
  config: NormalizedSpeedTestConfig;
  /**
   * Starts a run on the hook's current engine. `onStart` is called with the
   * engine's run id once the run has actually started (not when `start` returns
   * null because one is in flight). `start` and `stop` keep their identity
   * across renders.
   */
  start: (
    options?: SpeedTestRunOptions,
    onStart?: (runId: string) => void,
  ) => Promise<RunOutcome | null>;
  stop: () => void;
}

export interface UseSpeedTestOptions {
  /** Forwarded to `createSpeedTest`, for resolving relative target URLs. */
  baseUrl?: string;
  /**
   * Builds the engine in place of `createSpeedTest`, for component tests:
   * `(config, options) => createTestSpeedTest(config, { ...options, measurementAdapter })`.
   * Pass a stable function; a new one recreates the engine.
   */
  createEngine?: CreateEngine;
}

export function useSpeedTest(
  config: SpeedTestConfig,
  options: UseSpeedTestOptions = {},
): UseSpeedTestResult {
  const { baseUrl, createEngine = createSpeedTest } = options;
  const configSignature = useMemo(() => signatureConfig(config), [config]);

  // One stable engine per config and options. Recreated (during render) only
  // when one of them actually changes, so getState/getConfig and the
  // normalized config it exposes keep a stable identity between runs.
  const slotRef = useRef<EngineSlot | null>(null);
  let slot = slotRef.current;
  if (
    slot === null ||
    slot.configSignature !== configSignature ||
    slot.baseUrl !== baseUrl ||
    slot.createEngine !== createEngine
  ) {
    slot = {
      engine: createEngine(config, baseUrl === undefined ? {} : { baseUrl }),
      configSignature,
      baseUrl,
      createEngine,
    };
    slotRef.current = slot;
  }
  const { engine } = slot;

  const [state, setState] = useState<SpeedTestState>(() => engine.getState());
  const [result, setResult] = useState<SpeedTestResult | null>(null);
  const [error, setError] = useState<SpeedTestError | null>(null);
  const [partial, setPartial] = useState<PartialResult | null>(null);
  const [samples, setSamples] = useState<SpeedSample[]>([]);
  const [latencySamples, setLatencySamples] = useState<LatencySample[]>([]);
  const activeRunRef = useRef<ActiveRun | null>(null);
  const lastEngineRunRef = useRef<EngineRun | null>(null);
  // The engine the run-owned view (result, error, partial, samples) belongs to.
  const viewEngineRef = useRef(engine);

  // Each engine starts with a fresh view. `state` mirrors the engine for as long
  // as it is mounted, whichever run is in flight: this hook is the engine's only
  // driver, and a run disposed here may still be settling when the effect runs
  // again (Fast Refresh, `<Activity>`). Cleanup runs on config change and on
  // unmount, and stops the run this engine owns (ADR 0005) without waiting for
  // it to settle; the next `start()` on the same engine waits instead.
  useEffect(() => {
    setState(engine.getState());
    // A re-run on the same engine keeps the finished run on screen.
    if (viewEngineRef.current !== engine) {
      viewEngineRef.current = engine;
      setResult(null);
      setError(null);
      setPartial(null);
      setSamples([]);
      setLatencySamples([]);
    }
    const unsubscribe = engine.subscribe((nextState, event) => {
      if (event.type !== "window") {
        setState(nextState);
      }
    });
    return () => {
      unsubscribe();
      const activeRun = activeRunRef.current;
      activeRunRef.current = null;
      activeRun?.engine.stop(DISPOSED_REASON);
    };
  }, [engine]);

  const start = useCallback(
    async (
      options?: SpeedTestRunOptions,
      onStart?: (runId: string) => void,
    ): Promise<RunOutcome | null> => {
      if (activeRunRef.current) {
        return null;
      }
      // Read the slot at call time, so a `start` kept from an earlier render
      // still runs the engine this hook shows, not one it has replaced.
      const { engine } = slotRef.current!;
      const activeRun: ActiveRun = { engine, stopRequested: false };
      activeRunRef.current = activeRun;
      setResult(null);
      setError(null);
      setPartial(null);
      setSamples([]);
      setLatencySamples([]);
      const isCurrentRun = (): boolean => activeRunRef.current === activeRun;
      // A disposed run (StrictMode's simulated unmount, for one) may still be
      // aborting, and the engine rejects a second concurrent run.
      const previousEngineRun = lastEngineRunRef.current;
      if (previousEngineRun?.engine === engine) {
        await previousEngineRun.settled;
        if (!isCurrentRun()) {
          return null;
        }
      }
      // Every run-owned update goes through here, so a superseded run never writes.
      const subscribe = <TEvent extends SpeedTestEvent["type"]>(
        type: TEvent,
        handler: SpeedTestEventHandler<TEvent>,
      ) =>
        engine.on(type, (event) => {
          if (isCurrentRun()) {
            handler(event);
          }
        });
      const unsubscribers = [
        subscribe("start", (event) => onStart?.(event.runId)),
        subscribe("sample", (event) => {
          setSamples((current) => [...current, event.sample]);
        }),
        subscribe("latency-sample", (event) => {
          setLatencySamples((current) => [...current, event.sample]);
        }),
        subscribe("phase-reset", (event) => {
          setSamples((current) =>
            current.filter((sample) => sample.phase !== event.phase),
          );
          setLatencySamples((current) =>
            current.filter((sample) => sample.phase !== event.phase),
          );
        }),
        subscribe("result", (event) => setResult(event.result)),
        subscribe("error", (event) => setError(event.error)),
      ];
      try {
        const running = engine.run(options);
        lastEngineRunRef.current = { engine, settled: running.then(ignore, ignore) };
        if (activeRun.stopRequested) {
          engine.stop();
        }
        const outcome = await running;
        if (!isCurrentRun()) {
          return null;
        }
        if (outcome.ok) {
          setResult(outcome.result);
        } else {
          setError(outcome.error);
          setPartial(outcome.partial);
        }
        return outcome;
      } finally {
        unsubscribers.forEach((unsubscribe) => unsubscribe());
        if (isCurrentRun()) {
          activeRunRef.current = null;
        }
      }
    },
    [],
  );

  const stop = useCallback(() => {
    const activeRun = activeRunRef.current;
    if (!activeRun) {
      return;
    }
    // Covers a run still waiting for the engine: it stops as soon as it starts.
    activeRun.stopRequested = true;
    activeRun.engine.stop();
  }, []);

  return {
    state,
    result,
    error,
    partial,
    samples,
    latencySamples,
    config: engine.getConfig(),
    start,
    stop,
  };
}

function ignore(): void {}

function signatureConfig(config: SpeedTestConfig): string {
  if (isNormalizedConfig(config)) {
    return config.diagnostics.configHash;
  }
  // An edited copy carries the original's diagnostics, including when it was
  // normalized; leave them out so re-creating the same copy keeps the engine.
  return JSON.stringify({ ...config, diagnostics: undefined });
}
