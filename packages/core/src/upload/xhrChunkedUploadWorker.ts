import type { UploadMethod } from "../results/resultTypes";
import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";
import { nextAdaptiveUploadBytes } from "./uploadHelpers";

// A socket idles for one round trip while the server answers each request.
// Requests lasting ten round trips keep that idle time near 10%. From 200 ms
// the other sockets no longer cover the gaps (a 300 ms upload left 2-3% of the
// line idle), so requests last thirty round trips there.
const MIN_XHR_CHUNK_MS = 500;
const XHR_CHUNK_RTTS = 10;
const LONG_PATH_MS = 200;
const LONG_PATH_CHUNK_RTTS = 30;
// A long path can't spare the round trips of growing from a smaller first request.
const LONG_PATH_FIRST_BYTES = 64 * 1024;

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
  const { bodies, method } = job;
  if (!bodies?.length || !method) {
    throw new Error("XHR upload needs the shared request bodies and method");
  }
  const rttMs = job.idleRttMs ?? 0;
  const rtts = rttMs >= LONG_PATH_MS ? LONG_PATH_CHUNK_RTTS : XHR_CHUNK_RTTS;
  const targetMs = Math.max(MIN_XHR_CHUNK_MS, rtts * rttMs);
  // The body whose size is nearest the adaptive target, on a log scale.
  const nearest = (bytes: number) =>
    bodies.reduce((best, body) =>
      Math.abs(Math.log(body.size / bytes)) < Math.abs(Math.log(best.size / bytes))
        ? body
        : best,
    );
  let body = rttMs >= LONG_PATH_MS ? nearest(LONG_PATH_FIRST_BYTES) : bodies[0]!;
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
      const startedAt = performance.now();
      await sendChunk(method, job.target, body, reporter, (xhr) => {
        activeXhr = xhr;
      });
      if (!runtime.stopped) {
        runtime.post({ type: "uploaded", workerId: job.workerId, bytes: body.size });
        body = nearest(
          nextAdaptiveUploadBytes({
            currentBytes: body.size,
            elapsedMs: Math.max(1, performance.now() - startedAt),
            targetMs,
            minBytes: bodies[0]!.size,
            maxBytes: bodies.at(-1)!.size,
            maxGrowthFactor: 4,
          }),
        );
      }
    }
  } finally {
    reporter.flush();
  }
});
