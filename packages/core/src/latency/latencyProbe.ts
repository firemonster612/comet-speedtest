import type { NormalizedLatencyConfig } from "../config";
import type { LatencyResult, LatencySample } from "../results/resultTypes";
import { percentileFromSorted, sortNumbersInPlace } from "../sampling/percentile";
import { composeAbortSignal } from "../shared/abortSignals";

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * Probes only need response headers. A GET body left open keeps downloading
 * alongside the throughput phases and skews them, so cancel it once timed.
 * A failed cancel only means the body is already closed, so it is ignored.
 */
export function discardResponseBody(response: Response): void {
  response.body?.cancel().catch(() => {});
}

/**
 * Single collection path for latency samples, shared by the idle probe and the
 * loaded-latency worker. Both feed raw {@link LatencySample}s here; appending,
 * forwarding to the optional listener, and aggregation all happen in one place
 * so the two phases cannot diverge in how they assemble a {@link LatencyResult}.
 */
export class LatencyCollector {
  private readonly samples: LatencySample[] = [];

  constructor(private readonly emit?: (sample: LatencySample) => void) {}

  record(sample: LatencySample): LatencySample {
    this.samples.push(sample);
    this.emit?.(sample);
    return sample;
  }

  /**
   * Statistics of the samples since `fromMs`, or of all if none succeeded since.
   * `samples` keeps every one.
   */
  aggregate(fromMs = -Infinity): LatencyResult {
    const late = this.samples.filter((sample) => sample.endedAtMs >= fromMs);
    const counted = late.some((sample) => sample.ok) ? late : this.samples;
    return { ...aggregateLatency(counted), samples: [...this.samples] };
  }

  get count(): number {
    return this.samples.length;
  }
}

export function aggregateLatency(samples: readonly LatencySample[]): LatencyResult {
  const successful: number[] = [];
  let sum = 0;
  let deltaSum = 0;
  let prev = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i] as LatencySample;
    if (!sample.ok) {
      continue;
    }
    const ms = sample.latencyMs;
    if (successful.length > 0) {
      deltaSum += Math.abs(ms - prev);
    }
    prev = ms;
    sum += ms;
    successful.push(ms);
  }
  const count = successful.length;
  if (count === 0) {
    return {
      meanMs: null,
      medianMs: null,
      iqmMs: null,
      minMs: null,
      maxMs: null,
      p95Ms: null,
      jitterMs: null,
      samples: [...samples],
    };
  }
  const jitterMs = count >= 2 ? deltaSum / (count - 1) : null;
  // Safe to sort in place: jitter was already computed in chronological order.
  sortNumbersInPlace(successful);
  return {
    meanMs: sum / count,
    medianMs: percentileFromSorted(successful, 50),
    iqmMs: interquartileMeanFromSorted(successful),
    minMs: successful[0] ?? null,
    maxMs: successful[count - 1] ?? null,
    p95Ms: percentileFromSorted(successful, 95),
    jitterMs,
    samples: [...samples],
  };
}

/** Central-half mean with fractional boundary weights (IQR mean). */
function interquartileMeanFromSorted(sorted: readonly number[]): number {
  const n = sorted.length;
  if (n === 1) {
    return sorted[0]!;
  }
  const q = n / 4;
  const lo = Math.floor(q);
  const hi = n - 1 - lo;
  const edgeWeight = 1 - (q - lo);
  let weightedSum = (sorted[lo]! + sorted[hi]!) * edgeWeight;
  for (let i = lo + 1; i < hi; i += 1) {
    weightedSum += sorted[i]!;
  }
  return weightedSum / (n / 2);
}

export async function runIdleLatency(
  target: string,
  config: NormalizedLatencyConfig,
  emit: (sample: LatencySample) => void,
  signal: AbortSignal,
): Promise<LatencyResult> {
  if (!config.enabled || config.idleRequests === 0) {
    return aggregateLatency([]);
  }

  const collector = new LatencyCollector(emit);
  for (let index = 0; index < config.idleRequests; index += 1) {
    if (signal.aborted) {
      throw new Error("Run aborted");
    }
    const request = composeAbortSignal({ signal, timeoutMs: config.timeoutMs });
    const startedAtMs = nowMs();
    try {
      const response = await fetch(target, {
        method: config.method,
        cache: "no-store",
        signal: request.signal,
      });
      const endedAtMs = nowMs();
      discardResponseBody(response);
      collector.record({
        phase: "idle",
        startedAtMs,
        endedAtMs,
        latencyMs: endedAtMs - startedAtMs,
        ok: response.ok,
      });
    } catch {
      if (signal.aborted) {
        throw new Error("Run aborted");
      }
      const endedAtMs = nowMs();
      collector.record({
        phase: "idle",
        startedAtMs,
        endedAtMs,
        latencyMs: endedAtMs - startedAtMs,
        ok: false,
      });
    } finally {
      request.dispose();
    }
  }
  return collector.aggregate();
}

export interface ReachabilityResult {
  /** True only when a response (any status) actually came back. */
  reachable: boolean;
  status?: number;
  /** Set when the target could not be reached at all (network error / timeout). */
  reason?: string;
}

/**
 * A single fast connectivity probe, used as a pre-flight gate before the run.
 * It only reports *unreachable* for a true connection failure — a network error
 * (server down / DNS / CORS) or no response within the timeout (a hung, dropped
 * connection). A response with a non-2xx status is still "reachable": the server
 * answered, so the throughput phases (and their own error handling) decide what
 * that endpoint is worth. This keeps the gate from false-failing a setup whose
 * latency endpoint 404s while its download/upload endpoints work.
 */
export async function probeReachability(
  target: string,
  config: NormalizedLatencyConfig,
  signal: AbortSignal,
): Promise<ReachabilityResult> {
  const request = composeAbortSignal({ signal, timeoutMs: config.timeoutMs });
  try {
    const response = await fetch(target, {
      method: config.method,
      cache: "no-store",
      signal: request.signal,
    });
    discardResponseBody(response);
    return { reachable: true, status: response.status };
  } catch (error) {
    if (signal.aborted) {
      throw new Error("Run aborted");
    }
    const reason = request.signal.aborted
      ? `no response within ${config.timeoutMs} ms`
      : error instanceof Error
        ? error.message
        : String(error);
    return { reachable: false, reason };
  } finally {
    request.dispose();
  }
}
