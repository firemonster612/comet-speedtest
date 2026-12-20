import type { SpeedSample } from "../results/resultTypes";
import type { MeasurementRun } from "../sampling/measurementRun";
import { bitsPerSecond } from "../sampling/sampleCollector";
import { abortableDelay, composeAbortSignal } from "../shared/abortSignals";

export function withTestId(target: string, runId: string): string {
  const url = new URL(target);
  url.searchParams.set("cometTest", runId);
  return url.href;
}

interface Receipt {
  bytes: number;
  serverMs: number;
  nowMs: number;
}

const pollMs = 250;

export class UploadReceipts {
  private latest?: Receipt;
  private baseline?: Receipt;
  private errors = 0;
  private deadline = Infinity;
  firstReceiptAt: number | null = null;
  // Align warmup and the chart to client events. Rates always use
  // differences between the original server timestamps.
  private clockOffset = 0;

  constructor(
    private readonly run: MeasurementRun,
    private readonly warmupMs: number,
  ) {}

  get failed(): boolean {
    return this.latest ? this.errors >= 3 : performance.now() >= this.deadline;
  }

  async poll(url: string, signal: AbortSignal, idleRttMs: number): Promise<void> {
    const progressAt = performance.now();
    this.deadline = progressAt + Math.max(1500, 3 * idleRttMs);
    let next = progressAt + pollMs;
    while (!signal.aborted && !this.failed) {
      try {
        await abortableDelay(Math.max(0, next - performance.now()), signal);
      } catch {
        return;
      }
      if (this.failed) return;
      next = performance.now() + pollMs;
      const request = composeAbortSignal({
        signal,
        timeoutMs: this.latest ? 2000 : Math.ceil(this.deadline - performance.now()),
      });
      try {
        const response = await fetch(url, {
          signal: request.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Receipt unavailable");
        const receipt: Receipt = await response.json();
        if (this.failed || request.signal.aborted) return;
        const { bytes, serverMs, nowMs } = receipt;
        const previous = this.latest;
        if (
          !Number.isSafeInteger(bytes) ||
          bytes < 0 ||
          !Number.isFinite(serverMs) ||
          serverMs < 0 ||
          !Number.isFinite(nowMs) ||
          nowMs < serverMs ||
          (previous &&
            (bytes < previous.bytes ||
              serverMs < previous.serverMs ||
              (bytes > previous.bytes && serverMs === previous.serverMs)))
        ) {
          throw new Error("Invalid upload receipt");
        }
        this.errors = 0;
        if (!this.baseline) {
          this.firstReceiptAt = performance.now();
          this.clockOffset = this.firstReceiptAt - nowMs;
          this.baseline = receipt;
        }
        if (
          serverMs + this.clockOffset >=
          Math.max(this.run.workerStart, progressAt + this.warmupMs)
        ) {
          this.run.serverRate.record(serverMs, bytes);
        }
        this.latest = receipt;
      } catch {
        // The sink returns 404 until it reads the first upload byte.
        // During startup only the deadline can disable receipts.
        if (this.latest && !signal.aborted) this.errors++;
      } finally {
        request.dispose();
      }
    }
  }

  // A missed poll extends the next bin. Never invent a zero-duration rate
  // or subtract a browser counter from a server counter.
  sample(warmup: boolean): SpeedSample | null {
    const start = this.baseline;
    const end = this.latest;
    if (!start || !end || end.serverMs === start.serverMs) return null;
    this.baseline = end;
    const durationMs = end.serverMs - start.serverMs;
    const bytes = end.bytes - start.bytes;
    return {
      phase: "upload",
      warmup,
      startedAtMs: start.serverMs + this.clockOffset,
      endedAtMs: end.serverMs + this.clockOffset,
      durationMs,
      bytes,
      bitsPerSecond: bitsPerSecond(bytes, durationMs),
      workerBreakdown: [],
    };
  }
}
