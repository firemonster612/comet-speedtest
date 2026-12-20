import { createByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";

const PREFETCH_RATIO = 0.9;
// Only prefetch the next finite download file when response TTFB is noticeable;
// on ultra-low-RTT LAN/loopback, overlapping two huge responses per worker adds
// socket contention against the browser's HTTP/1.1 per-origin connection limit.
const PREFETCH_MIN_TTFB_MS = 5;
// Each read fills this reused buffer instead of a new chunk, so a fast download
// leaves the garbage collector nothing to catch up on.
const READ_BYTES = 256 * 1024;

function buildCacheBustPrefix(target: string, workerId: string): string {
  const url = new URL(target);
  url.searchParams.set("worker", workerId);
  const base = url.toString();
  return `${base}${base.includes("?") ? "&" : "?"}t=`;
}

runMeasurementWorker("start-download", async (job, runtime) => {
  runtime.post({ type: "ready", workerId: job.workerId });
  const urlPrefix = buildCacheBustPrefix(job.target, job.workerId);
  const reporter = createByteReporter({
    workerId: job.workerId,
    phase: "download",
    post: runtime.post,
    ...(job.reportIntervalMs === undefined
      ? {}
      : { reportIntervalMs: job.reportIntervalMs }),
  });
  runtime.onStop(() => reporter.flush());

  let seq = 0;
  const startFetch = (): Promise<Response> =>
    fetch(`${urlPrefix}${Date.now()}-${++seq}`, {
      cache: "no-store",
      signal: runtime.signal,
    }).then((response) => {
      runtime.post({ type: "response", workerId: job.workerId });
      return response;
    });

  let nextFetch: Promise<Response> | null = null;
  let shouldPrefetch = false;
  let measuredTtfb = false;
  let buffer = new ArrayBuffer(READ_BYTES);

  try {
    while (!runtime.stopped) {
      let response: Response;
      if (nextFetch !== null) {
        response = await nextFetch;
        nextFetch = null;
      } else {
        const startedAt = measuredTtfb ? 0 : performance.now();
        response = await startFetch();
        if (!measuredTtfb) {
          measuredTtfb = true;
          shouldPrefetch = performance.now() - startedAt >= PREFETCH_MIN_TTFB_MS;
        }
      }
      if (!response.ok) {
        throw new Error(`Download failed with HTTP ${response.status}`);
      }
      // Guard against SPA / catch-all servers that answer 200 with an HTML page.
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/html")) {
        throw new Error(
          "Download endpoint returned an HTML page instead of test data; check the download URL.",
        );
      }
      if (!response.body) {
        const body = await response.arrayBuffer();
        reporter.add(body.byteLength);
        continue;
      }

      const contentLengthHeader = response.headers.get("content-length");
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      const prefetchAt =
        shouldPrefetch && Number.isFinite(contentLength) && contentLength > 0
          ? contentLength * PREFETCH_RATIO
          : 0;
      let received = 0;

      // Engines without byte streams (or without BYOB readers) fall back to
      // default reads.
      const body = response.body;
      let byob: ReadableStreamBYOBReader | null = null;
      try {
        byob = body.getReader({ mode: "byob" });
      } catch {}
      const plain = byob ? null : body.getReader();
      try {
        while (!runtime.stopped) {
          const chunk = plain
            ? await plain.read()
            : await byob!.read(new Uint8Array(buffer));
          // A BYOB read transfers the buffer; take it back, even from the final read.
          if (byob && chunk.value) buffer = chunk.value.buffer as ArrayBuffer;
          if (chunk.done) {
            break;
          }
          const length = chunk.value.byteLength;
          received += length;
          reporter.add(length);
          if (prefetchAt > 0 && nextFetch === null && received >= prefetchAt) {
            nextFetch = startFetch();
            // Attach a no-op rejection handler immediately so a prefetch that fails
            // before the next loop iteration awaits it does not fire unhandledrejection.
            nextFetch.then(
              () => {},
              () => {},
            );
          }
        }
      } finally {
        (plain ?? byob)?.releaseLock();
      }
    }
  } finally {
    reporter.flush();
    // Prevent an unhandled rejection if a prefetched request aborts on stop.
    nextFetch?.catch(() => {});
  }
});
