import { CHUNK_METHOD, runChunkedUploadWorker } from "./chunkedUpload";

runChunkedUploadWorker((target, blob, reporter, signal) => {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    signal.onabort = () => xhr.abort();
    let lastLoaded = 0;
    xhr.open(CHUNK_METHOD, target, true);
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
      resolve();
    };
    xhr.onerror = () => reject(new Error("XHR upload failed"));
    xhr.onabort = () => resolve();
    xhr.send(blob);
  });
});
