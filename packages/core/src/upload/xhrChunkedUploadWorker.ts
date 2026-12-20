import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import { makeUploadBuffer, nextAdaptiveUploadBytes } from "./uploadHelpers";

const MIN_XHR_CHUNK_BYTES = 64 * 1024;
// A socket idles for one round trip while the server answers each request.
// Requests lasting ten round trips keep that idle time near 10%.
const MIN_XHR_CHUNK_MS = 500;
const XHR_CHUNK_RTTS = 10;

function sendChunk(
  target: string,
  blob: Blob,
  reporter: ByteReporter,
  register: (xhr: XMLHttpRequest) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register(xhr);
    let lastLoaded = 0;
    xhr.open("POST", target, true);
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
  const maxChunkBytes = job.chunkSizeBytes;
  const minChunkBytes = Math.min(maxChunkBytes, MIN_XHR_CHUNK_BYTES);
  const targetMs = Math.max(MIN_XHR_CHUNK_MS, XHR_CHUNK_RTTS * (job.idleRttMs ?? 0));
  const buffer = makeUploadBuffer(maxChunkBytes);
  let currentChunkBytes = minChunkBytes;
  let cachedBlob: Blob | null = null;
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
    while (!runtime.stopped) {
      if (!cachedBlob || cachedBlob.size !== currentChunkBytes) {
        const slice: Uint8Array<ArrayBuffer> =
          currentChunkBytes === maxChunkBytes
            ? buffer
            : buffer.subarray(0, currentChunkBytes);
        if (!cachedBlob) runtime.post({ type: "ready", workerId: job.workerId });
        cachedBlob = new Blob([slice], { type: "application/octet-stream" });
      }
      const startedAt = performance.now();
      await sendChunk(job.target, cachedBlob, reporter, (xhr) => {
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
