import { createByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";

const PREFETCH_RATIO = 0.9;
// Only prefetch the next finite download file when response TTFB is noticeable;
// on ultra-low-RTT LAN/loopback, overlapping two huge responses per worker adds
// socket contention against the browser's HTTP/1.1 per-origin connection limit.
const PREFETCH_MIN_TTFB_MS = 5;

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

      const reader = response.body.getReader();
      try {
        while (!runtime.stopped) {
          const chunk = await reader.read();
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
        reader.releaseLock();
      }
    }
  } finally {
    reporter.flush();
    // Prevent an unhandled rejection if a prefetched request aborts on stop.
    nextFetch?.catch(() => {});
  }
});
