import { minimumDefaultWorkers } from "../config/defaults";
import type { WorkerPhaseOptions } from "./phases";
import { countOrigins } from "./phaseTargets";

/** Bytes a download socket keeps in flight, as planned for upload sockets. */
const socketBytes = 8 * 1500;

/**
 * Long paths plan one download socket per 10 ms of RTT, but a slow line fills
 * on a few, and 30 sockets of ten packets each overflow its queue for seconds:
 * receipt polls stall and sockets never get a byte. The first wave starts the
 * default count. After the first bin the rest follow while the transfer is
 * still in slow start; on a full line only enough start to cover the
 * bandwidth-delay product at the rate seen.
 */
export class DownloadWave {
  private firstAt: number | undefined;
  private bytes = 0;
  private firstHalf = 0;
  private decided = false;

  constructor(
    readonly planned: number,
    readonly first: number,
    private readonly binMs: number,
    private readonly idleRttMs: number,
  ) {}

  record(at: number, bytes: number): void {
    this.firstAt ??= at;
    this.bytes += bytes;
    if (at < this.firstAt + this.binMs / 2) this.firstHalf = this.bytes;
  }

  /** Workers to start now: once, at the end of the first bin. */
  more(at: number): number {
    const firstAt = this.firstAt;
    if (this.decided || firstAt === undefined || at < firstAt + this.binMs) return 0;
    this.decided = true;
    const rest = this.planned - this.first;
    // Slow start doubles the rate every round trip; a full line holds it.
    if (this.bytes - this.firstHalf > 1.5 * this.firstHalf) return rest;
    const bitsPerSecond = (this.bytes * 8000) / (at - firstAt);
    const needed = Math.ceil((bitsPerSecond * this.idleRttMs) / 8000 / socketBytes);
    return Math.max(0, Math.min(rest, needed - this.first));
  }
}

/** A wave for a download planned past the default count, unless set in config. */
export function downloadWave(
  { phase, config, workerTargets, idleRttMs }: WorkerPhaseOptions,
  binMs: number,
): DownloadWave | null {
  const planned = workerTargets.length;
  const first = Math.min(
    planned,
    Math.max(minimumDefaultWorkers, countOrigins(workerTargets)),
  );
  return phase === "download" &&
    config.test.download.workers === undefined &&
    planned > first
    ? new DownloadWave(planned, first, binMs, idleRttMs)
    : null;
}
