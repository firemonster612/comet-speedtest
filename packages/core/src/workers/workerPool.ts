import type { WorkerCommand, WorkerEvent } from "./workerProtocol";

export interface ManagedWorker {
  id: string;
  worker: Worker;
}

export class WorkerPool {
  private readonly workers: ManagedWorker[] = [];

  constructor(private readonly onEvent: (event: WorkerEvent) => void) {}

  start(
    id: string,
    worker: Worker,
    command: WorkerCommand,
    fallback?: () => Promise<Worker | null>,
  ): void {
    const managed: ManagedWorker = { id, worker };
    this.workers.push(managed);
    this.attach(managed, command, fallback);
  }

  stop(reason: string): void {
    for (const managed of this.workers) {
      // Messages already queued from this worker are dropped, not delivered to a
      // phase that has finished.
      managed.worker.onmessage = null;
      managed.worker.onerror = null;
      managed.worker.postMessage({ type: "stop", reason } satisfies WorkerCommand);
      setTimeout(() => managed.worker.terminate(), 0);
    }
    this.workers.splice(0, this.workers.length);
  }

  drop(id: string): void {
    const index = this.workers.findIndex((managed) => managed.id === id);
    if (index < 0) return;
    const { worker } = this.workers[index]!;
    this.workers.splice(index, 1);
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  }

  size(): number {
    return this.workers.length;
  }

  private attach(
    managed: ManagedWorker,
    command: WorkerCommand,
    fallback?: () => Promise<Worker | null>,
  ): void {
    let receivedMessage = false;
    const { worker } = managed;
    worker.onmessage = (message: MessageEvent<WorkerEvent>) => {
      receivedMessage = true;
      this.onEvent(message.data);
    };
    worker.onerror = (event) => {
      if (!receivedMessage && fallback) {
        void this.retry(managed, command, fallback, event.message);
      } else {
        this.reportError(managed.id, event.message);
      }
    };
    worker.postMessage(command);
  }

  /** Swap a worker that failed to load (before its first message) for the fallback. */
  private async retry(
    managed: ManagedWorker,
    command: WorkerCommand,
    fallback: () => Promise<Worker | null>,
    message: string,
  ): Promise<void> {
    const failed = managed.worker;
    failed.onmessage = null;
    failed.onerror = null;
    failed.terminate();
    const retryWorker = await fallback().catch(() => null);
    if (!this.workers.includes(managed)) {
      retryWorker?.terminate();
      return;
    }
    if (!retryWorker) {
      this.reportError(managed.id, message);
      return;
    }
    managed.worker = retryWorker;
    this.attach(managed, command);
  }

  private reportError(workerId: string, message: string): void {
    this.onEvent({ type: "error", workerId, error: { message } });
  }
}
