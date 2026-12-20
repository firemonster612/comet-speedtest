import type { SpeedSample } from "../results/resultTypes";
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
  // Only for plotting samples alongside client events. Rates always use
  // differences between the original server timestamps.
  private clockOffset = 0;

  get failed(): boolean {
    return this.errors >= 3;
  }

  async poll(url: string, signal: AbortSignal): Promise<void> {
    let next = performance.now() + pollMs;
    while (!signal.aborted && !this.failed) {
      try {
        await abortableDelay(Math.max(0, next - performance.now()), signal);
      } catch {
        return;
      }
      next = performance.now() + pollMs;
      const request = composeAbortSignal({ signal, timeoutMs: 2000 });
      try {
        const response = await fetch(url, {
          signal: request.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Receipt unavailable");
        const receipt: Receipt = await response.json();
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
          this.clockOffset = performance.now() - nowMs;
          this.baseline = receipt;
        }
        this.latest = receipt;
      } catch {
        if (!signal.aborted) this.errors++;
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
