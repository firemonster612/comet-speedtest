import { abortableDelay } from "../shared/abortSignals";
import { createPreloadedWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./uploadReceipts";
import type { WorkerStartup } from "./workerStartup";

export async function startWorkers(
  options: WorkerPhaseOptions,
  workers: WorkerPool,
  startup: WorkerStartup,
  count: number,
): Promise<void> {
  const { dataLimit } = options.progress;
  const reportIntervalMs = 25;
  const gap = Math.min(50, options.idleRttMs / 8);
  for (let worker = options.progress.workers.selected; worker < count; worker++) {
    if (worker > 0 && gap > 0 && !dataLimit.reached) {
      await abortableDelay(gap, options.signal);
    }
    if (dataLimit.reached) break;
    const target = options.workerTargets[worker]!;
    const workerId = `${options.phase}-${worker}`;
    const handle = await createPreloadedWorker(
      options.phase === "download"
        ? "fetch-stream-download"
        : options.uploadTransport === "fetch-stream"
          ? "fetch-stream-upload"
          : "xhr-chunked-upload",
      workerId,
    );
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
