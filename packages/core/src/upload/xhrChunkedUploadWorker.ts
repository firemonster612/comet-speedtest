import type { UploadMethod } from "../results/resultTypes";
import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import { nextAdaptiveUploadBytes } from "./uploadHelpers";

const MIN_XHR_CHUNK_BYTES = 64 * 1024;
// A socket idles for one round trip while the server answers each request.
// Requests lasting ten round trips keep that idle time near 10%.
const MIN_XHR_CHUNK_MS = 500;
const XHR_CHUNK_RTTS = 10;

function sendChunk(
  method: UploadMethod,
  target: string,
  blob: Blob,
  reporter: ByteReporter,
  register: (xhr: XMLHttpRequest) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register(xhr);
    let lastLoaded = 0;
    xhr.open(method, target, true);
    xhr.upload.onprogress = (event) => {
      const delta = event.loaded - lastLoaded;
      if (delta > 0) {
        lastLoaded = event.loaded;
        reporter.add(delta);
      }
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(`XHR upload failed with HTTP ${xhr.status}`));
        return;
      }
      if (lastLoaded < blob.size) {
        reporter.add(blob.size - lastLoaded);
      }
      reporter.flush();
      resolve(blob.size);
    };
    xhr.onerror = () => reject(new Error("XHR upload failed"));
    xhr.onabort = () => resolve(lastLoaded);
    xhr.send(blob);
  });
}

runMeasurementWorker("start-upload", async (job, runtime) => {
  const { payload, method } = job;
  if (!payload || !method) throw new Error("XHR upload needs the payload and method");
  const maxChunkBytes = payload.size;
  const minChunkBytes = Math.min(maxChunkBytes, MIN_XHR_CHUNK_BYTES);
  const targetMs = Math.max(MIN_XHR_CHUNK_MS, XHR_CHUNK_RTTS * (job.idleRttMs ?? 0));
  let currentChunkBytes = minChunkBytes;
  const reporter = createByteReporter({
    workerId: job.workerId,
    phase: "upload",
    post: runtime.post,
    ...(job.reportIntervalMs === undefined
      ? {}
      : { reportIntervalMs: job.reportIntervalMs }),
  });
  let activeXhr: XMLHttpRequest | null = null;
  runtime.onStop(() => {
    reporter.flush();
    activeXhr?.abort();
  });
  try {
    runtime.post({ type: "ready", workerId: job.workerId });
    while (!runtime.stopped) {
      const blob = payload.slice(0, currentChunkBytes, "application/octet-stream");
      const startedAt = performance.now();
      await sendChunk(method, job.target, blob, reporter, (xhr) => {
        activeXhr = xhr;
      });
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
