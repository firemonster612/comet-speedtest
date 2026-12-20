import type { SpeedTestDiagnostics, ThroughputPhase } from "../results/resultTypes";
import type { MeasurementRun } from "../sampling/measurementRun";
import type { WorkerPool } from "../workers/workerPool";

// Request dispatch is not payload delivery. Until a worker transfers bytes,
// keep it out of the measured count and hold the measurement boundary.
export class WorkerStartup {
  private readonly pending = new Map<string, number>();
  private readonly timeout: number;
  private firstPayload?: number;

  constructor(
    private readonly pool: WorkerPool,
    private readonly counts: SpeedTestDiagnostics["workers"][ThroughputPhase],
    private readonly run: MeasurementRun,
    idleRttMs: number,
  ) {
    this.timeout = Math.max(500, Math.ceil(4 * idleRttMs));
    counts.selected = counts.measured = 0;
  }

  select(id: string, at: number): void {
    this.counts.selected++;
    this.pending.set(id, at + this.timeout);
    this.run.workerStart = Infinity;
  }

  dispatch(id: string, at: number): void {
    if (this.pending.has(id)) this.pending.set(id, at + this.timeout);
  }

  payload(id: string, at: number): boolean {
    const deadline = this.pending.get(id);
    if (deadline === undefined) return true;
    // The existing phase watchdog governs a wholly silent pool. Never drop
    // the whole pool while waiting for the first working connection.
    this.firstPayload ??= at;
    const late = at > this.firstPayload && at > deadline;
    this.pending.delete(id);
    if (late) this.pool.drop(id);
    else this.counts.measured++;
    if (!this.pending.size) this.run.workerStart = at;
    return !late;
  }

  nextDeadline(): number {
    return this.firstPayload === undefined
      ? Infinity
      : Math.min(...this.pending.values());
  }

  expire(at: number): void {
    for (const [id, deadline] of this.pending) {
      if (at < deadline) continue;
      this.pending.delete(id);
      this.pool.drop(id);
      if (!this.pending.size) this.run.workerStart = at;
    }
  }
}
