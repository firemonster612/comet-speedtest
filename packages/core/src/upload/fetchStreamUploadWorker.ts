import { createByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import { makeUploadBuffer } from "./uploadHelpers";

const MIN_STREAM_CHUNK_BYTES = 32 * 1024;
const FAST_PULL_MS = 15;
const FAST_PULLS_TO_GROW = 4;

runMeasurementWorker("start-upload", async (job, runtime) => {
  const maxChunkBytes = job.chunkSizeBytes;
  const buffer = makeUploadBuffer(maxChunkBytes);
  let currentChunkBytes = Math.min(maxChunkBytes, MIN_STREAM_CHUNK_BYTES);
  let fastPullStreak = 0;
  let lastPullAt = 0;
  const reporter = createByteReporter({
    workerId: job.workerId,
    phase: "upload",
    post: runtime.post,
    ...(job.reportIntervalMs === undefined
      ? {}
      : { reportIntervalMs: job.reportIntervalMs }),
  });
  runtime.onStop(() => reporter.flush());

  try {
    let lastEnqueuedBytes = 0;
    // The first pull fills the queue. Each later pull means fetch took the previous chunk.
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (runtime.stopped) {
            reporter.flush();
            controller.close();
            return;
          }
          const now = performance.now();
          if (lastEnqueuedBytes > 0) {
            reporter.add(lastEnqueuedBytes);
            if (currentChunkBytes < maxChunkBytes && lastPullAt > 0) {
              if (now - lastPullAt <= FAST_PULL_MS) {
                fastPullStreak += 1;
                if (fastPullStreak >= FAST_PULLS_TO_GROW) {
                  currentChunkBytes = Math.min(maxChunkBytes, currentChunkBytes * 2);
                  fastPullStreak = 0;
                }
              } else {
                fastPullStreak = 0;
              }
            }
          }
          lastPullAt = now;
          const view =
            currentChunkBytes === maxChunkBytes
              ? buffer
              : buffer.subarray(0, currentChunkBytes);
          lastEnqueuedBytes = view.byteLength;
          controller.enqueue(view);
        },
      },
      {
        highWaterMark: 1,
      },
    );

    runtime.post({ type: "ready", workerId: job.workerId });
    const response = await fetch(job.target, {
      method: "POST",
      body,
      cache: "no-store",
      signal: runtime.signal,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    if (!response.ok) {
      throw new Error(`Upload failed with HTTP ${response.status}`);
    }
    if (!runtime.stopped) {
      throw new Error(
        "Upload endpoint responded before draining the streaming body; read the full request body before returning 204.",
      );
    }
  } finally {
    reporter.flush();
  }
});
