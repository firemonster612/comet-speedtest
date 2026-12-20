import type { ThroughputPhase } from "../results/resultTypes";
import type { ByteEvent } from "./sampleCollector";

interface WorkerTiming {
  first: number;
  last: number;
  offset: number;
  bytes: number;
}

// Progress reports use each worker's own time origin. The shortest observed
// transit time includes that offset. Only excess delay measures scheduling lag.
export class ClientPressure {
  private readonly workers = new Map<string, WorkerTiming>();
  private readonly interval: number;
  private reports = 0;
  private late = 0;
  private gaps = 0;
  private stalls = 0;

  constructor(reportIntervalMs: number) {
    this.interval = reportIntervalMs;
  }

  record(event: ByteEvent, received: number): void {
    const { workerId, at, bytes } = event;
    const transit = received - at;
    const worker = this.workers.get(workerId);
    if (!worker) {
      this.workers.set(workerId, { first: at, last: at, offset: transit, bytes: 0 });
      return;
    }
    worker.offset = Math.min(worker.offset, transit);
    if (at - worker.first >= 500) {
      this.reports++;
      worker.bytes += bytes;
      if (transit - worker.offset > this.interval / 2) this.late++;
      const gap = at - worker.last;
      if (gap > 1.5 * this.interval) this.gaps++;
      if (gap >= 3 * this.interval) this.stalls++;
    }
    worker.last = at;
  }

  limited(
    phase: ThroughputPhase,
    bps: number,
    idle: number,
    loaded: number | null,
  ): boolean {
    const count = this.workers.size;
    // Require sustained traffic above a gigabit and enough reports per stream
    // to separate a few startup delays from persistent contention.
    if (bps < 1e9 || count < 2 || this.reports < 20 * count) return false;
    const delayed = this.late >= this.reports * 0.01;
    const added = idle > 0 && loaded !== null ? loaded - idle : Infinity;
    if (phase === "upload") {
      // Even a busy client should keep up with most report ticks. Repeated
      // long pauses between pulls suggest backpressure, even with low RTT.
      const steady = this.gaps < this.reports / 2 && this.stalls < this.reports * 0.05;
      return steady && (delayed || added < 10);
    }
    // With a busy reader the browser divides work evenly across streams.
    // Scheduling lag alone also occurs on fully utilised, accurate links.
    const bytes = Array.from(this.workers.values(), (worker) => worker.bytes);
    // The probe includes browser scheduling even on a delayed link.
    // Allow 5 ms for dispatch in addition to half an unloaded round trip.
    const shortQueue = added < 5 + idle / 2;
    return (delayed || shortQueue) && Math.max(...bytes) < 1.25 * Math.min(...bytes);
  }
}
