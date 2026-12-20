import { createInlineWorker, createWorker, type WorkerHandle } from "./createWorker";
import type { WorkerKind } from "./inlineWorkerSources";

type Transport = "fetch-stream" | "xhr-chunked";

export function uploadWorkerKind(transport: Transport) {
  return transport === "fetch-stream" ? "fetch-stream-upload" : "xhr-chunked-upload";
}

// Loading scripts after a saturated download can queue them behind seconds of
// unread data. Only the upload phase posts start commands to these workers.
export class UploadPreload {
  private readonly idle = new Map<string, WorkerHandle>();
  private kind?: WorkerKind;
  private closed = false;

  prepare(transport: Transport, count: number): void {
    const kind = uploadWorkerKind(transport);
    this.kind = kind;
    for (let i = 0; i < count; i++) {
      // A missed preload leaves the normal phase startup path intact.
      void this.load(kind, `upload-${i}`).catch(() => {});
    }
  }

  private async load(kind: WorkerKind, name: string) {
    // All slots share one Blob URL. Strict worker-src policies need URL workers.
    const inline = await createInlineWorker(kind, name).catch(() => null);
    const handle = inline
      ? {
          worker: inline,
          fallback: async () => (await createWorker(kind, name)).worker,
        }
      : await createWorker(kind, name);
    if (this.closed) {
      handle.worker.terminate();
      return;
    }
    handle.worker.onerror = (error) => {
      error.preventDefault();
      this.idle.delete(name);
      handle.worker.terminate();
    };
    this.idle.set(name, handle);
  }

  take(kind: WorkerKind, name: string) {
    if (kind !== this.kind) return;
    const handle = this.idle.get(name);
    this.idle.delete(name);
    return handle;
  }

  dispose(): void {
    this.closed = true;
    for (const { worker } of this.idle.values()) worker.terminate();
    this.idle.clear();
  }
}
