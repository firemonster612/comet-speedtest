import type { SpeedSample } from "../results/resultTypes";
import { bitsPerSecond } from "../sampling/sampleCollector";
import { createWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./uploadReceipts";

// A probe doubles the active pool. Skip one RTT of queued bytes, then
// compare all traffic since that step with the preceding pool's rate.
export function connectionPlan(options: WorkerPhaseOptions) {
  const { test } = options.config;
  const { warmupMs, intervalMs } = test.sampling;
  const limit = options.workerTargets.length;
  const rtt = options.idleRttMs;
  const windowMs = Math.max(500, 2 * rtt);
  if (
    limit <= 8 ||
    test[options.phase].workers !== undefined ||
    warmupMs <= Math.ceil(1000 / intervalMs) * intervalMs
  ) {
    return { start: limit };
  }
  // High-latency, low-rate paths spend much of warmup opening requests.
  const minimumRate = Math.max(16_000_000, rtt * 200_000);
  let measureFrom = rtt;
  let bytes = 0;
  let delivered = 0;
  let deliveryMs = 0;
  let previousRate = 0;
  function record(elapsed: number, amount: number) {
    if (elapsed >= measureFrom) bytes += amount;
  }
  function probe(
    startedAt: number,
    elapsed: number,
    count: number,
    receipt?: SpeedSample | null,
  ) {
    if (receipt && receipt.startedAtMs >= startedAt + measureFrom) {
      delivered += receipt.bytes;
      deliveryMs += receipt.durationMs;
    }
    const duration = receipt === undefined ? elapsed - measureFrom : deliveryMs;
    if (count >= limit || elapsed < 1000 || duration < windowMs) return count;
    const rate = bitsPerSecond(receipt === undefined ? bytes : delivered, duration);
    if (rate < minimumRate || rate <= previousRate * 1.1) return count;
    previousRate = rate;
    measureFrom = elapsed + rtt;
    bytes = delivered = deliveryMs = 0;
    return Math.min(limit, count * 2);
  }
  return { start: 8, record, probe };
}

export async function startWorkers(
  options: WorkerPhaseOptions,
  workers: WorkerPool,
  count: number,
  deadline = Infinity,
): Promise<void> {
  const { dataLimit } = options.progress;
  const reportIntervalMs = 25;
  for (let worker = workers.size(); worker < count; worker++) {
    if (dataLimit.reached || options.signal.aborted) break;
    const target = options.workerTargets[worker]!;
    const workerId = `${options.phase}-${worker}`;
    const handle = await createWorker(
      options.phase === "download"
        ? "fetch-stream-download"
        : options.uploadTransport === "fetch-stream"
          ? "fetch-stream-upload"
          : "xhr-chunked-upload",
      workerId,
    );
    if (options.signal.aborted || dataLimit.reached || nowMs() >= deadline) {
      handle.worker.terminate();
      break;
    }
    workers.start(
      workerId,
      handle.worker,
      options.phase === "download"
        ? {
            type: "start-download",
            job: {
              workerId,
              target,
              runId: options.runId,
              reportIntervalMs,
            },
          }
        : {
            type: "start-upload",
            job: {
              workerId,
              target: withTestId(target, options.runId),
              runId: options.runId,
              chunkSizeBytes:
                options.uploadTransport === "fetch-stream"
                  ? options.config.test.upload.streamChunkSizeBytes
                  : options.config.test.upload.fallbackChunkSizeBytes,
              reportIntervalMs,
            },
          },
      handle.fallback,
    );
  }
}
