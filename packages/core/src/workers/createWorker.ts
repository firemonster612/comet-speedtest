import { INLINE_WORKER_SOURCES, type WorkerKind } from "./inlineWorkerSources";

const blobUrls = new Map<WorkerKind, Promise<string | null>>();
let preferInline = false;

export interface WorkerHandle {
  worker: Worker;
  fallback?: () => Promise<Worker | null>;
}

/**
 * Create a measurement worker.
 *
 * Production builds use statically analyzable `new URL(..., import.meta.url)`
 * module workers, so bundlers emit separate assets (compatible with strict
 * `worker-src 'self'` CSP). Where those URLs cannot resolve (Vite pre-bundling
 * `@comet-speedtest/core` into `/.vite/deps/`, or a bundler that drops worker
 * assets), it uses the build-time inline Blob workers instead. These sources ship
 * with the entry point so a saturated link cannot stall worker creation.
 */
export async function createWorker(
  kind: WorkerKind,
  name: string,
): Promise<WorkerHandle> {
  if (preferInline || import.meta.url.includes("/.vite/deps/")) {
    const inline = await createInlineWorker(kind, name);
    if (inline) {
      return { worker: inline };
    }
  }
  return {
    worker: createUrlWorker(kind, name),
    fallback: () => {
      preferInline = true;
      return createInlineWorker(kind, name);
    },
  };
}

// The app loads all worker sources with its entry point. Every slot of a
// given kind shares one Blob URL, even when it joins a saturated download.
export async function createPreloadedWorker(
  kind: WorkerKind,
  name: string,
): Promise<WorkerHandle> {
  if (!INLINE_WORKER_SOURCES[kind]) return createWorker(kind, name);
  const inline = await createInlineWorker(kind, name).catch(() => null);
  return inline
    ? { worker: inline, fallback: async () => createUrlWorker(kind, name) }
    : { worker: createUrlWorker(kind, name) };
}

function createUrlWorker(kind: WorkerKind, name: string): Worker {
  switch (kind) {
    case "fetch-stream-download":
      return new Worker(
        new URL("../download/fetchStreamDownloadWorker.js", import.meta.url),
        { type: "module", name },
      );
    case "fetch-stream-upload":
      return new Worker(
        new URL("../upload/fetchStreamUploadWorker.js", import.meta.url),
        { type: "module", name },
      );
    case "fetch-blob-upload":
      return new Worker(
        new URL("../upload/fetchBlobUploadWorker.js", import.meta.url),
        { type: "module", name },
      );
    case "xhr-chunked-upload":
      return new Worker(
        new URL("../upload/xhrChunkedUploadWorker.js", import.meta.url),
        { type: "module", name },
      );
    case "loaded-latency":
      return new Worker(new URL("../latency/loadedLatencyWorker.js", import.meta.url), {
        type: "module",
        name,
      });
  }
}

async function createInlineWorker(
  kind: WorkerKind,
  name: string,
): Promise<Worker | null> {
  let url = blobUrls.get(kind);
  if (!url) {
    url = inlineBlobUrl(kind);
    blobUrls.set(kind, url);
  }
  const resolved = await url;
  return resolved ? new Worker(resolved, { type: "module", name }) : null;
}

async function inlineBlobUrl(kind: WorkerKind): Promise<string | null> {
  if (typeof Blob === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  const source = INLINE_WORKER_SOURCES[kind];
  return source
    ? URL.createObjectURL(new Blob([source], { type: "text/javascript" }))
    : null;
}
