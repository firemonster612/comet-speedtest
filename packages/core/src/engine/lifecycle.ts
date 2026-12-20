import type {
  RunOutcome,
  SpeedTestError,
  SpeedTestState,
} from "../results/resultTypes";

/** Thrown by `run()` while the engine already has a run in flight. */
export class RunActiveError extends Error {
  readonly code = "run-active";

  constructor() {
    super("A speed test run is already active.");
    this.name = "RunActiveError";
  }
}

export function initialState(): Extract<SpeedTestState, { status: "idle" }> {
  return {
    status: "idle",
    phase: null,
    runId: null,
    startedAt: null,
    completedAt: null,
    latestSample: null,
    latestLatencySample: null,
    result: null,
    error: null,
  };
}

export function runningState(runId: string, startedAt: string): SpeedTestState {
  return { ...initialState(), status: "running", runId, startedAt };
}

export function errorState(error: SpeedTestError): SpeedTestState {
  return {
    ...initialState(),
    status: "error",
    completedAt: new Date().toISOString(),
    error,
  };
}

type RunningState = Extract<SpeedTestState, { status: "running" }>;

export function updateProgress(
  state: SpeedTestState,
  changes: Partial<
    Pick<RunningState, "phase" | "latestSample" | "latestLatencySample">
  >,
): SpeedTestState {
  return state.status === "running" ? { ...state, ...changes } : state;
}

export function settledState(
  state: SpeedTestState,
  outcome: RunOutcome,
  aborted: boolean,
): SpeedTestState {
  if (state.status !== "running") {
    throw new Error("Cannot settle a speed test that is not running.");
  }
  if (outcome.ok) {
    return {
      ...state,
      status: "complete",
      phase: null,
      completedAt: outcome.result.completedAt,
      result: outcome.result,
    };
  }
  const failure = {
    ...state,
    completedAt: outcome.partial?.completedAt ?? new Date().toISOString(),
    error: outcome.error,
  };
  return aborted ? { ...failure, status: "aborted" } : { ...failure, status: "error" };
}

export function cloneSpeedTestState(state: SpeedTestState): SpeedTestState {
  if (state.status !== "running") {
    return structuredCloneSafe(state);
  }
  return {
    ...state,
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

export function toSpeedTestError(
  error: unknown,
  fallback: SpeedTestError,
): SpeedTestError {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "recoverable" in error
  ) {
    return error as SpeedTestError;
  }
  if (error instanceof Error) {
    return {
      ...fallback,
      message: error.message,
      cause: error,
    };
  }
  return {
    ...fallback,
    message: String(error),
  };
}

export function makeRunId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}
