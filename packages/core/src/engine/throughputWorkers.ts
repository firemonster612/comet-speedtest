import { makeUploadPayload } from "../upload/uploadHelpers";
import { createPreloadedWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./receipts";
import type { WorkerStartup } from "./workerStartup";

export async function startWorkers(
  options: WorkerPhaseOptions,
  workers: WorkerPool,
  startup: WorkerStartup,
  count: number,
): Promise<void> {
  const { dataLimit } = options.progress;
  const reportIntervalMs = 25;
  const payload =
    options.phase === "upload" && options.uploadTransport === "xhr-chunked"
      ? makeUploadPayload(options.config.test.upload.fallbackChunkSizeBytes)
      : undefined;
  for (let worker = options.progress.workers.selected; worker < count; worker++) {
    const target = options.workerTargets[worker]!;
    if (dataLimit.reached) break;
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
              target: withTestId(target, options.runId),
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
              idleRttMs: options.idleRttMs,
              reportIntervalMs,
              ...(payload && { payload, method: options.uploadMethod ?? "POST" }),
            },
          },
      handle.fallback,
    );
  }
}
