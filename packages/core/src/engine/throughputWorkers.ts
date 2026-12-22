import { makeUploadBodies } from "../upload/uploadHelpers";
import { createPreloadedWorker } from "../workers/createWorker";
import type { WorkerPool } from "../workers/workerPool";
import { nowMs } from "./lifecycle";
import type { WorkerPhaseOptions } from "./phases";
import { withTestId } from "./receipts";
import type { WorkerStartup } from "./workerStartup";

/**
 * The smallest upload request. Each one's headers take line capacity that no
 * count includes: 16 KiB requests read a 4 Mbit/s upload 3% low. Without
 * receipts a slow upload counts by answered requests, and needs them that small
 * to get enough answers. With an unknown RTT, a long path would never grow from
 * there.
 */
const COUNTED_BYTES = 64 * 1024;
const ANSWERED_BYTES = 16 * 1024;

/** Starts workers `from` up to (not including) `to` on their planned targets. */
export async function startWorkers(
  options: WorkerPhaseOptions,
  workers: WorkerPool,
  startup: WorkerStartup,
  from: number,
  to: number,
): Promise<void> {
  const { dataLimit } = options.progress;
  const reportIntervalMs = 25;
  const bodies =
    options.phase === "upload" && options.uploadTransport === "xhr-chunked"
      ? makeUploadBodies(
          options.config.test.upload.fallbackChunkSizeBytes,
          options.config.targets.uploadReceipts || options.idleRttMs === 0
            ? COUNTED_BYTES
            : ANSWERED_BYTES,
        )
      : undefined;
  for (let worker = from; worker < to; worker++) {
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
              ...(bodies && { bodies, method: options.uploadMethod ?? "POST" }),
            },
          },
      handle.fallback,
    );
  }
}
