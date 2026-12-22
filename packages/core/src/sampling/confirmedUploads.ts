import { bitsPerSecond } from "./sampleCollector";
import { BLOCK_BYTES, slowRate } from "./variation";
import type { ArrivalRate } from "./windows";

/**
 * What the server confirmed of an upload: its receipts, and the bodies of
 * requests it answered. A browser's own count includes full socket buffers,
 * many times what arrived on a slow line.
 */
export class ConfirmedUploads {
  /** Every worker that sent, with its answered bytes and last answer. */
  private readonly workers = new Map<string, { bytes: number; at: number }>();
  private readonly stopped = new Set<string>();

  constructor(
    private readonly receipts: ArrivalRate,
    private readonly intervalMs: number,
  ) {}

  sent(workerId: string): void {
    if (!this.workers.has(workerId))
      this.workers.set(workerId, { bytes: 0, at: -Infinity });
  }

  answered(workerId: string, at: number, bytes: number): void {
    const before = this.workers.get(workerId)?.bytes ?? 0;
    this.workers.set(workerId, { bytes: before + bytes, at });
  }

  failed(workerId: string): void {
    this.stopped.add(workerId);
  }

  /**
   * A slow upload's rate by answered requests, over all workers and each up to
   * its own last answer: requests in flight say nothing yet. A failed worker
   * leaves its share of the line to the others, so its bytes count over the
   * whole time. Null while a running worker has no answer, or on a line too fast
   * to need it.
   */
  answeredRate(startedAt: number): number | null {
    if (!this.slow(startedAt)) return null;
    let total = 0;
    const last = this.lastAnswerAt;
    if (!(last > startedAt)) return null;
    for (const [id, { bytes, at }] of this.workers) {
      const until = this.stopped.has(id) ? last : at;
      if (until <= startedAt) return null;
      total += bitsPerSecond(bytes, until - startedAt);
    }
    return total;
  }

  /**
   * Whether the upload is slow: by the receipts' rate once they carried one
   * block (two lumpy readings can read either way), else by all answered bytes
   * up to the last answer. With neither, nothing shows the line is fast, so it
   * counts as slow.
   */
  slow(startedAt: number): boolean {
    if (this.receipts.countedBytes >= BLOCK_BYTES)
      return slowRate(this.receipts.plainBitsPerSecond, this.intervalMs);
    const answers = [...this.workers.values()];
    const last = this.lastAnswerAt;
    const bytes = answers.reduce((sum, answer) => sum + answer.bytes, 0);
    return (
      !(last > startedAt) ||
      slowRate(bitsPerSecond(bytes, last - startedAt), this.intervalMs)
    );
  }

  private get lastAnswerAt(): number {
    return Math.max(...[...this.workers.values()].map(({ at }) => at));
  }

  /**
   * Receipts that carried under one block in all: server counts move in lumps
   * (42 kB in one poll on a 0.1 Mbit/s line, faster than the line), so a rate
   * across a few of them can read 50% high.
   */
  get thin(): boolean {
    return (
      this.receipts.countedBytes < BLOCK_BYTES &&
      slowRate(this.receipts.plainBitsPerSecond, this.intervalMs)
    );
  }

  /** Whether thin receipts can still fill a block before a run-on phase must end. */
  get filling(): boolean {
    return this.receipts.countedBytes >= 0.4 * BLOCK_BYTES;
  }
}
