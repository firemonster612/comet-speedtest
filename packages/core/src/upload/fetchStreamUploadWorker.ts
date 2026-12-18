import { createByteReporter } from "../workers/byteBatcher";
import { runMeasurementWorker } from "../workers/workerRuntime";

function makeChunk(size: number): Uint8Array {
  const chunk = new Uint8Array(size);
  for (let index = 0; index < chunk.length; index += 4096) {
    chunk[index] = index % 251;
  }
  return chunk;
}

runMeasurementWorker("start-upload", async (job, runtime) => {
  runtime.post({ type: "ready", workerId: job.workerId });
  const chunk = makeChunk(job.chunkSizeBytes);
  const reporter = createByteReporter({
    workerId: job.workerId,
    phase: "upload",
    post: runtime.post,
    ...(job.reportIntervalMs === undefined
      ? {}
      : { reportIntervalMs: job.reportIntervalMs }),
  });
  runtime.onStop(() => reporter.flush());

  // The stream pulls once on construction and again only after fetch takes the
  // queued chunk (highWaterMark: 1 uses native chunk-count strategy with zero
  // per-chunk size() callback overhead), so a pull proves the previous chunk
  // left the queue.
  let hasEnqueued = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (runtime.stopped) {
          reporter.flush();
          controller.close();
          return;
        }
        if (hasEnqueued) {
          reporter.add(chunk.byteLength);
        }
        controller.enqueue(chunk);
        hasEnqueued = true;
      },
    },
    {
      highWaterMark: 1,
    },
  );
  try {
    const response = await fetch(job.target, {
      method: "POST",
      body,
      cache: "no-store",
      signal: runtime.signal,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    if (!response.ok) {
      throw new Error(`Upload failed with HTTP ${response.status}`);
    }
    if (!runtime.stopped) {
      throw new Error(
        "Upload endpoint responded before draining the streaming body; read the full request body before returning 204.",
      );
    }
  } finally {
    reporter.flush();
  }
});
