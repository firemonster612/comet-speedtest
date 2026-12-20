import type { SpeedSample } from "../results/resultTypes";
import { bitsPerSecond } from "../sampling/sampleCollector";
import { createPreloadedWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./uploadReceipts";
import type { WorkerStartup } from "./workerStartup";

// Only the first pool needs a probe. Skip the first RTT of queued bytes,
// then measure the aggregate over at least half a second and two RTTs.
export function connectionPlan(options: WorkerPhaseOptions) {
  const { test } = options.config;
  const limit = options.workerTargets.length;
  const rtt = options.idleRttMs;
  const windowMs = Math.max(500, 2 * rtt);
  if (limit <= 8 || test[options.phase].workers !== undefined) return { start: limit };
  // High-latency, low-rate paths spend much of warmup opening requests.
  const minimumRate = Math.max(16_000_000, rtt * 200_000);
  let bytes = 0;
  let delivered = 0;
  let deliveryMs = 0;
  function record(elapsed: number, amount: number) {
    if (elapsed >= rtt) bytes += amount;
  }
  function probe(startedAt: number, elapsed: number, receipt?: SpeedSample | null) {
    // A satellite upload may have no complete receipt window during warmup.
    if (options.phase === "upload" && rtt >= 400) return true;
    if (receipt && receipt.startedAtMs >= startedAt + rtt) {
      delivered += receipt.bytes;
      deliveryMs += receipt.durationMs;
    }
    const duration = receipt === undefined ? elapsed - rtt : deliveryMs;
    if (elapsed < 1000 || duration < windowMs) return false;
    return (
      bitsPerSecond(receipt === undefined ? bytes : delivered, duration) >= minimumRate
    );
  }
  return { start: 8, record, probe };
}

export async function startWorkers(
  options: WorkerPhaseOptions,
  workers: WorkerPool,
  startup: WorkerStartup,
  count: number,
  deadline = Infinity,
): Promise<void> {
  const { dataLimit } = options.progress;
  const reportIntervalMs = 25;
  for (let worker = options.progress.workers.selected; worker < count; worker++) {
    const target = options.workerTargets[worker]!;
    if (dataLimit.reached || options.signal.aborted) break;
    const workerId = `${options.phase}-${worker}`;
    const handle = await createPreloadedWorker(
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
    startup.select(workerId, nowMs());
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
