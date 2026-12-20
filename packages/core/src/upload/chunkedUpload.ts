import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import { nextAdaptiveUploadBytes } from "./uploadHelpers";

export const CHUNK_METHOD = "POST";
const MIN_CHUNK_BYTES = 64 * 1024;
// A socket idles for one round trip while the server answers each request.
// Requests lasting ten round trips keep that idle time near 10%.
const MIN_CHUNK_MS = 500;
const CHUNK_RTTS = 10;

export function runChunkedUploadWorker(
  sendChunk: (
    target: string,
    blob: Blob,
    reporter: ByteReporter,
    signal: AbortSignal,
  ) => Promise<void>,
): void {
  runMeasurementWorker("start-upload", async (job, runtime) => {
    const { payload } = job;
    if (!payload) throw new Error("Chunked upload needs the shared payload");
    const maxChunkBytes = payload.size;
    const minChunkBytes = Math.min(maxChunkBytes, MIN_CHUNK_BYTES);
    const targetMs = Math.max(MIN_CHUNK_MS, CHUNK_RTTS * (job.idleRttMs ?? 0));
    let currentChunkBytes = minChunkBytes;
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
      runtime.post({ type: "ready", workerId: job.workerId });
      while (!runtime.stopped) {
        const blob = payload.slice(0, currentChunkBytes, "application/octet-stream");
        const startedAt = performance.now();
        await sendChunk(job.target, blob, reporter, runtime.signal);
        if (!runtime.stopped) {
          currentChunkBytes = nextAdaptiveUploadBytes({
            currentBytes: currentChunkBytes,
            elapsedMs: Math.max(1, performance.now() - startedAt),
            targetMs,
            minBytes: minChunkBytes,
            maxBytes: maxChunkBytes,
            maxGrowthFactor: 4,
            alignBytes: 16_384,
          });
        }
      }
    } finally {
      reporter.flush();
    }
  });
}
