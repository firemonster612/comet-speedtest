import { createByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import {
  FAST_UPLOAD_WORKER_BPS,
  makeUploadBuffer,
  nextAdaptiveUploadBytes,
} from "./uploadHelpers";

const MIN_STREAM_CHUNK_BYTES = 32 * 1024;
const INITIAL_BODY_BYTES = 128 * 1024;
const MIN_BODY_BYTES = 64 * 1024;
const MAX_FINITE_BODY_BYTES = 4 * 1024 * 1024;
const TARGET_BODY_MS = 500;
const FAST_PULL_MS = 15;
const FAST_PULLS_TO_GROW = 4;

runMeasurementWorker("start-upload", async (job, runtime) => {
  runtime.post({ type: "ready", workerId: job.workerId });
  const maxChunkBytes = job.chunkSizeBytes;
  const buffer = makeUploadBuffer(maxChunkBytes);
  let currentChunkBytes = Math.min(maxChunkBytes, MIN_STREAM_CHUNK_BYTES);
  let targetBodyBytes = Math.max(INITIAL_BODY_BYTES, maxChunkBytes);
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
    while (!runtime.stopped) {
      const bodyLimit = targetBodyBytes;
      let bytesEnqueued = 0;
      let lastEnqueuedBytes = 0;
      let streamClosed = false;
      const startedAt = performance.now();

      // The stream pulls once on construction and again only after fetch takes
      // the queued chunk (highWaterMark: 1). On slow links, closing finite
      // bodies and awaiting the server's 204 ACK caps in-flight OS/proxy TCP
      // send buffers; once a worker sustains high throughput it promotes to
      // continuous streaming with zero per-request round-trip overhead.
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (runtime.stopped) {
              reporter.flush();
              streamClosed = true;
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
            if (bytesEnqueued >= bodyLimit) {
              lastEnqueuedBytes = 0;
              reporter.flush(now);
              streamClosed = true;
              controller.close();
              return;
            }
            lastPullAt = now;
            const remaining = bodyLimit - bytesEnqueued;
            const nextBytes = Math.min(currentChunkBytes, remaining);
            const view =
              nextBytes === maxChunkBytes ? buffer : buffer.subarray(0, nextBytes);
            lastEnqueuedBytes = view.byteLength;
            bytesEnqueued += view.byteLength;
            controller.enqueue(view);
          },
        },
        {
          highWaterMark: 1,
        },
      );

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
      if (!runtime.stopped && !streamClosed) {
        throw new Error(
          "Upload endpoint responded before draining the streaming body; read the full request body before returning 204.",
        );
      }
      if (runtime.stopped) {
        break;
      }
      const elapsedMs = Math.max(1, performance.now() - startedAt);
      const workerBps = (bytesEnqueued * 8 * 1000) / elapsedMs;
      if (workerBps >= FAST_UPLOAD_WORKER_BPS) {
        currentChunkBytes = maxChunkBytes;
        targetBodyBytes = Number.POSITIVE_INFINITY;
      } else {
        targetBodyBytes = nextAdaptiveUploadBytes({
          currentBytes: bytesEnqueued,
          elapsedMs,
          targetMs: TARGET_BODY_MS,
          minBytes: MIN_BODY_BYTES,
          maxBytes: MAX_FINITE_BODY_BYTES,
          maxGrowthFactor: 3,
          alignBytes: 32_768,
        });
      }
    }
  } finally {
    reporter.flush();
  }
});
