import { createWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./uploadReceipts";

// On long paths the first second mostly measures startup. Give every
// reachable origin the full warmup there and on short custom tests.
export function connectionPlan(options: WorkerPhaseOptions) {
  const { test } = options.config;
  const { warmupMs, intervalMs } = test.sampling;
  const limit = options.workerTargets.length;
  const probeSample = Math.ceil(1000 / intervalMs);
  if (
    limit <= 8 ||
    test[options.phase].workers !== undefined ||
    options.idleRttMs >= 50 ||
    warmupMs <= probeSample * intervalMs
  ) {
    return { start: limit, probeSample: null };
  }
  return { start: 8, probeSample };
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
