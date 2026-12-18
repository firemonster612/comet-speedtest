import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";

const MIN_XHR_CHUNK_BYTES = 64 * 1024;
const TARGET_XHR_CHUNK_MS = 350;

function makeBuffer(size: number): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(size);
  for (let index = 0; index < chunk.length; index += 4096) {
    chunk[index] = index % 251;
  }
  return chunk;
}

function nextAdaptiveChunkBytes(
  currentBytes: number,
  elapsedMs: number,
  minBytes: number,
  maxBytes: number,
): number {
  if (minBytes >= maxBytes || elapsedMs <= 0) {
    return maxBytes;
  }
  const desired = Math.round((currentBytes * TARGET_XHR_CHUNK_MS) / elapsedMs);
  const capped = Math.min(
    currentBytes * 4,
    Math.max(Math.round(currentBytes / 2), desired),
  );
  const aligned = Math.round(capped / 16_384) * 16_384;
  return Math.max(minBytes, Math.min(maxBytes, aligned));
}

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
      resolve(blob.size);
    };
    xhr.onerror = () => reject(new Error("XHR upload failed"));
    xhr.onabort = () => resolve(lastLoaded);
    xhr.send(blob);
  });
}

runMeasurementWorker("start-upload", async (job, runtime) => {
  runtime.post({ type: "ready", workerId: job.workerId });
  const maxChunkBytes = job.chunkSizeBytes;
  const minChunkBytes = Math.min(maxChunkBytes, MIN_XHR_CHUNK_BYTES);
  const buffer = makeBuffer(maxChunkBytes);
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
    while (!runtime.stopped) {
      const slice =
        currentChunkBytes === maxChunkBytes
          ? buffer
          : buffer.subarray(0, currentChunkBytes);
      const blob = new Blob([slice], { type: "application/octet-stream" });
      const startedAt = performance.now();
      await sendChunk(job.target, blob, reporter, (xhr) => {
        activeXhr = xhr;
      });
      if (!runtime.stopped) {
        currentChunkBytes = nextAdaptiveChunkBytes(
          currentChunkBytes,
          Math.max(1, performance.now() - startedAt),
          minChunkBytes,
          maxChunkBytes,
        );
      }
    }
  } finally {
    reporter.flush();
  }
});
