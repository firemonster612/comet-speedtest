import { createByteReporter, type ByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";

function makeBlob(size: number): Blob {
  return new Blob([new Uint8Array(size)], { type: "application/octet-stream" });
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
  const blob = makeBlob(job.chunkSizeBytes);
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
      await sendChunk(job.target, blob, reporter, (xhr) => {
        activeXhr = xhr;
      });
    }
  } finally {
    reporter.flush();
  }
});
