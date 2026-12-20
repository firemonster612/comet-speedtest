import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vite";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(packageRoot, "dist");

const workerEntries = {
  "fetch-stream-download": resolve(distRoot, "download/fetchStreamDownloadWorker.js"),
  "fetch-stream-upload": resolve(distRoot, "upload/fetchStreamUploadWorker.js"),
  "fetch-blob-upload": resolve(distRoot, "upload/fetchBlobUploadWorker.js"),
  "xhr-chunked-upload": resolve(distRoot, "upload/xhrChunkedUploadWorker.js"),
  "loaded-latency": resolve(distRoot, "latency/loadedLatencyWorker.js"),
};

const bundled = {};
for (const [kind, entry] of Object.entries(workerEntries)) {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: true,
      target: "es2022",
      lib: {
        entry,
        formats: ["es"],
        fileName: () => "worker.js",
      },
      // Lib mode skips whitespace minification for ES output; force full minify.
      rolldownOptions: { output: { minify: true } },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunk = outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .find((item) => item.type === "chunk");
  if (!chunk) {
    throw new Error(`Failed to bundle inline worker "${kind}" from ${entry}.`);
  }
  bundled[kind] = chunk.code;
}

await writeFile(
  resolve(distRoot, "workers/inlineWorkerSources.js"),
  `export const INLINE_WORKER_SOURCES = ${JSON.stringify(bundled, null, 2)};\n`,
);
