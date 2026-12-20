import { bitsPerSecond } from "../sampling/sampleCollector";
import { createWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./uploadReceipts";

// Two equal windows let us distinguish rising throughput from a full link.
// Long paths can still be in slow start at the first sample.
export function connectionPlan(options: WorkerPhaseOptions) {
  const { test } = options.config;
  const { warmupMs, intervalMs } = test.sampling;
  const limit = options.workerTargets.length;
  const half = Math.ceil(500 / intervalMs);
  if (
    limit <= 8 ||
    test[options.phase].workers !== undefined ||
    warmupMs <= 2 * half * intervalMs
  ) {
    return { start: limit };
  }
  const minimumRate = options.idleRttMs >= 150 ? 75_000_000 : 25_000_000;
  let midpoint = 0;
  let firstBytes = 0;
  function expand(sample: number, elapsed: number, bytes: number) {
    if (sample === half) {
      midpoint = elapsed;
      firstBytes = bytes;
    }
    return (
      sample === 2 * half &&
      bitsPerSecond(bytes, elapsed) >= minimumRate &&
      bitsPerSecond(bytes - firstBytes, elapsed - midpoint) >
        1.1 * bitsPerSecond(firstBytes, midpoint)
    );
  }
  return { start: 8, expand };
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
