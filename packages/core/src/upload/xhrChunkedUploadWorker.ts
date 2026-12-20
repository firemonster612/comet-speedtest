import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import { makeUploadBuffer, nextAdaptiveUploadBytes } from "./uploadHelpers";

const MIN_XHR_CHUNK_BYTES = 64 * 1024;
// Linux restarts a connection's congestion window after it idles for one
// retransmission timeout, at least the RTT plus 200 ms.
const IDLE_MARGIN_MS = 150;

interface Chunk {
  /** Settles once the browser has handed the whole body to the socket. */
  sent: Promise<void>;
  /** Settles when the server responds. */
  done: Promise<void>;
}

function sendChunk(
  target: string,
  blob: Blob,
  reporter: ByteReporter,
  active: Set<XMLHttpRequest>,
): Chunk {
  const xhr = new XMLHttpRequest();
  active.add(xhr);
  let lastLoaded = 0;
  let markSent = () => {};
  const sent = new Promise<void>((resolve) => {
    markSent = resolve;
  });
  const done = new Promise<void>((resolve, reject) => {
    xhr.open("POST", target, true);
    xhr.upload.onprogress = (event) => {
      const delta = event.loaded - lastLoaded;
      if (delta > 0) {
        lastLoaded = event.loaded;
        reporter.add(delta);
      }
    };
    xhr.upload.onload = () => markSent();
    xhr.onloadend = () => {
      active.delete(xhr);
      markSent();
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
      resolve();
    };
    xhr.onerror = () => reject(new Error("XHR upload failed"));
    xhr.onabort = () => resolve();
    xhr.send(blob);
  });
  // The loop awaits `done` one chunk later; don't report it unhandled meanwhile.
  done.catch(() => {});
  return { sent, done };
}

// Each request idles for a round trip while the server answers. The next body
// starts once the previous one is on the wire, so two requests overlap and the
// worker keeps sending. A body should take a little longer than the round trip,
// so the previous answer is back, but not so long that its idle connection
// restarts slow start.
runMeasurementWorker("start-upload", async (job, runtime) => {
  const maxChunkBytes = job.chunkSizeBytes;
  const minChunkBytes = Math.min(maxChunkBytes, MIN_XHR_CHUNK_BYTES);
  const targetMs = (job.idleRttMs ?? 0) + IDLE_MARGIN_MS;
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
  const active = new Set<XMLHttpRequest>();
  runtime.onStop(() => {
    reporter.flush();
    for (const xhr of active) xhr.abort();
  });
  let previous: Promise<void> = Promise.resolve();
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
      const chunk = sendChunk(job.target, cachedBlob, reporter, active);
      await chunk.sent;
      const sendMs = performance.now() - startedAt;
      // At most two requests in flight: one sending, one awaiting its answer.
      await previous;
      previous = chunk.done;
      if (!runtime.stopped) {
        currentChunkBytes = nextAdaptiveUploadBytes({
          currentBytes: currentChunkBytes,
          elapsedMs: Math.max(1, sendMs),
          targetMs,
          minBytes: minChunkBytes,
          maxBytes: maxChunkBytes,
          maxGrowthFactor: 4,
          alignBytes: 16_384,
        });
      }
    }
    await previous;
  } finally {
    reporter.flush();
  }
});
