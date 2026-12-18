import type { ThroughputPhase } from "../results/resultTypes";
import { abortableDelay } from "../shared/abortSignals";
import type { WorkerEvent } from "./workerProtocol";

const DEFAULT_BYTE_REPORT_INTERVAL_MS = 25;

export interface ByteReporter {
  add: (bytes: number, at?: number) => void;
  flush: (at?: number) => void;
}

/**
 * Coalesces per-chunk byte updates inside a measurement worker before posting
 * them to the main thread. The first positive chunk flushes immediately so the
 * engine's first-byte watchdog observes data with zero added delay; later
 * chunks batch up to `reportIntervalMs` and schedule a trailing flush so
 * transferred bytes are never stranded during stalls or ACK waits.
 */
export function createByteReporter(options: {
  workerId: string;
  phase: ThroughputPhase;
  post: (event: WorkerEvent) => void;
  reportIntervalMs?: number;
}): ByteReporter {
  const intervalMs = Math.max(
    0,
    options.reportIntervalMs ?? DEFAULT_BYTE_REPORT_INTERVAL_MS,
  );
  let pendingBytes = 0;
  let lastPostAt = -Infinity;
  let reportedFirstByte = false;
  let trailingTimer: AbortController | null = null;

  const cancelTrailing = (): void => {
    if (trailingTimer) {
      trailingTimer.abort();
      trailingTimer = null;
    }
  };

  const flush = (at = performance.now()): void => {
    cancelTrailing();
    if (pendingBytes <= 0) {
      return;
    }
    const bytes = pendingBytes;
    pendingBytes = 0;
    lastPostAt = at;
    reportedFirstByte = true;
    options.post({
      type: "bytes",
      workerId: options.workerId,
      phase: options.phase,
      bytes,
      at,
    });
  };

  const scheduleTrailing = (delayMs: number): void => {
    if (trailingTimer) {
      return;
    }
    const controller = new AbortController();
    trailingTimer = controller;
    void abortableDelay(Math.max(1, delayMs), controller.signal).then(
      () => {
        if (trailingTimer === controller) {
          trailingTimer = null;
          flush();
        }
      },
      () => {},
    );
  };

  const add = (bytes: number, at?: number): void => {
    if (bytes <= 0) {
      return;
    }
    pendingBytes += bytes;
    if (!reportedFirstByte || intervalMs === 0) {
      flush(at);
      return;
    }
    const now = at ?? performance.now();
    const elapsed = now - lastPostAt;
    if (elapsed >= intervalMs) {
      flush(now);
      return;
    }
    scheduleTrailing(intervalMs - elapsed);
  };

  return { add, flush };
}
