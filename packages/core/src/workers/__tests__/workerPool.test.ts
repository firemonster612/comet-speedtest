import { describe, expect, it, vi } from "vitest";

import { WorkerPool } from "../workerPool";
import type { WorkerEvent } from "../workerProtocol";

class FakeWorker {
  onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly messages: unknown[] = [];
  terminated = false;

  postMessage(message: unknown): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(event: WorkerEvent): void {
    this.onmessage?.({ data: event } as MessageEvent<WorkerEvent>);
  }

  emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

describe("WorkerPool", () => {
  it("forwards worker events, posts stop, and terminates workers", async () => {
    const events: WorkerEvent[] = [];
    const pool = new WorkerPool((event) => events.push(event));
    const worker = new FakeWorker();

    pool.start("download-0", worker as unknown as Worker, {
      type: "start-download",
      job: {
        workerId: "download-0",
        target: "https://speed.example.test/download.bin",
        runId: "run-1",
      },
    });
    const bytesEvent: WorkerEvent = {
      type: "bytes",
      workerId: "download-0",
      phase: "download",
      bytes: 1024,
      at: 10,
    };
    worker.emit(bytesEvent);
    pool.stop("done");

    expect(events).toEqual([bytesEvent]);
    expect(worker.messages.at(-1)).toEqual({ type: "stop", reason: "done" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(worker.terminated).toBe(true);
    expect(pool.size()).toBe(0);
  });

  it("drops messages a worker had queued when the pool stops", () => {
    const onEvent = vi.fn();
    const pool = new WorkerPool(onEvent);
    const worker = new FakeWorker();
    pool.start("upload-0", worker as unknown as Worker, {
      type: "start-upload",
      job: { workerId: "upload-0", target: "/u", runId: "run-1", chunkSizeBytes: 1 },
    });

    pool.stop("phase complete");
    worker.emit({ type: "ready", workerId: "upload-0" });

    expect(onEvent).not.toHaveBeenCalled();
  });

  const command = {
    type: "start-download" as const,
    job: { workerId: "download-0", target: "/d", runId: "run-1" },
  };

  it("retries with the fallback worker when the primary fails before ready, but not after", async () => {
    const events: WorkerEvent[] = [];
    const pool = new WorkerPool((event) => events.push(event));
    const primary = new FakeWorker();
    const fallback = new FakeWorker();

    pool.start("download-0", primary as unknown as Worker, command, async () => {
      return fallback as unknown as Worker;
    });
    primary.emitError("404");
    await vi.waitFor(() => expect(fallback.messages).toEqual([command]));

    expect(primary.terminated).toBe(true);
    expect(events).toEqual([]);

    fallback.emit({ type: "ready", workerId: "download-0" });
    fallback.emitError("runtime crash");
    expect(events).toEqual([
      { type: "ready", workerId: "download-0" },
      { type: "error", workerId: "download-0", error: { message: "runtime crash" } },
    ]);
  });

  it("terminates a fallback worker that arrives after the pool stopped", async () => {
    const pool = new WorkerPool(() => {});
    const primary = new FakeWorker();
    const fallback = new FakeWorker();
    let resolveFallback = (_worker: Worker) => {};

    pool.start("download-0", primary as unknown as Worker, command, () => {
      return new Promise<Worker>((resolve) => (resolveFallback = resolve));
    });
    primary.emitError("404");
    pool.stop("done");
    resolveFallback(fallback as unknown as Worker);

    await vi.waitFor(() => expect(fallback.terminated).toBe(true));
    expect(fallback.messages).toEqual([]);
  });
});
