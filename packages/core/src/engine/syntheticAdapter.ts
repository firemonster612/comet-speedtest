import { LatencyCollector } from "../latency/latencyProbe";
import type { LatencyResult } from "../results/resultTypes";
import { MeasurementRun } from "../sampling/measurementRun";
import type { ThroughputPhaseResult } from "./phaseResult";
import type {
  DeterministicPhaseAdapter,
  IdleLatencyOptions,
  PhaseOptions,
} from "./phases";

/** Idle probes take 12, 13 and 14 ms in turn, so jitter is non-zero. */
const SYNTHETIC_IDLE_LATENCY_MS = 12;

/** Lets `stop()` and test timers run between steps, as they would during a real run. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Fixed measurements on a virtual clock, so identical config gives identical
 * results however fast the host runs.
 */
export class SyntheticMeasurementAdapter implements DeterministicPhaseAdapter {
  async runIdleLatency(options: IdleLatencyOptions): Promise<LatencyResult> {
    const latencyConfig = options.config.test.latency;
    const latency = new LatencyCollector(options.emit);
    const requests = latencyConfig.enabled ? latencyConfig.idleRequests : 0;
    let now = 0;
    for (let index = 0; index < requests; index += 1) {
      await yieldToEventLoop();
      if (options.signal.aborted) {
        throw new Error("Run aborted");
      }
      const latencyMs = SYNTHETIC_IDLE_LATENCY_MS + (index % 3);
      latency.record({
        phase: "idle",
        startedAtMs: now,
        endedAtMs: now + latencyMs,
        latencyMs,
        ok: true,
      });
      now += latencyMs;
    }
    return latency.aggregate();
  }

  async runPhase(options: PhaseOptions): Promise<ThroughputPhaseResult> {
    const sampling = options.config.test.sampling;
    let now = 0;
    const run = new MeasurementRun(
      options.phase,
      sampling,
      options.config.result.includeRawSamples,
      () => now,
    );
    const latency = new LatencyCollector(options.emit.latency);
    const bytesPerWorker = options.phase === "download" ? 1_250_000 : 625_000;
    const workerCount = options.workerTargets.length;

    for (let index = 0; !run.stopReason && !options.signal.aborted; index += 1) {
      await yieldToEventLoop();
      now += sampling.intervalMs;
      for (let worker = 0; worker < workerCount; worker += 1) {
        run.record({
          workerId: `${options.phase}-${worker}`,
          bytes: bytesPerWorker,
          at: now,
        });
      }
      const sample = run.sample(now)!;
      options.emit.sample(sample);
      if (options.loadedLatency && options.config.test.latency.enabled) {
        latency.record({
          phase: options.phase,
          startedAtMs: sample.startedAtMs,
          endedAtMs: sample.endedAtMs,
          latencyMs: options.phase === "download" ? 18 + index : 26 + index,
          ok: true,
        });
      }
    }

    const { throughput, windows } = run.finish();
    for (const window of windows) {
      options.emit.window(window);
    }

    return {
      stopReason: run.stopReason,
      workersStarted: workerCount,
      loadedLatency:
        options.loadedLatency && options.config.test.latency.enabled
          ? latency.aggregate()
          : null,
      throughput,
      workerErrors: [],
    };
  }
}
