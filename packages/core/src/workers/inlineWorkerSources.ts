export type WorkerKind =
  | "fetch-stream-download"
  | "fetch-stream-upload"
  | "fetch-blob-upload"
  | "xhr-chunked-upload"
  | "loaded-latency";

/**
 * Populated during `@comet-speedtest/core` build with minified standalone
 * worker bundles so pre-bundled dev servers (such as Vite `dev` without
 * `optimizeDeps.exclude`) can spawn Blob workers with zero bundler config.
 */
export const INLINE_WORKER_SOURCES: Partial<Record<WorkerKind, string>> = {};
