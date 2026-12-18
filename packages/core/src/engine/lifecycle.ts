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

export function initialState(): SpeedTestState {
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

export function settledState(
  state: SpeedTestState,
  outcome: RunOutcome,
  aborted: boolean,
): SpeedTestState {
  if (outcome.ok) {
    return {
      ...state,
      status: "complete",
      phase: null,
      completedAt: outcome.result.completedAt,
      result: outcome.result,
    };
  }
  return {
    ...state,
    status: aborted ? "aborted" : "error",
    completedAt: outcome.partial?.completedAt ?? new Date().toISOString(),
    error: outcome.error,
  };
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
