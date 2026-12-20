import { CHUNK_METHOD, runChunkedUploadWorker } from "./chunkedUpload";

runChunkedUploadWorker(async (target, blob, reporter, signal) => {
  const response = await fetch(target, { method: CHUNK_METHOD, body: blob, signal });
  if (!response.ok) throw new Error(`Upload failed with HTTP ${response.status}`);
  if (signal.aborted) return;
  reporter.add(blob.size);
  reporter.flush();
});
