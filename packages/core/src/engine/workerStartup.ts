import type { SpeedTestDiagnostics, ThroughputPhase } from "../results/resultTypes";
import type { MeasurementRun } from "../sampling/measurementRun";

// A deadline bounds the wait for the first payload. A slow connection can
// still contribute after that point, particularly after upload preflight.
export class WorkerStartup {
  private readonly pending = new Map<string, number>();
  private readonly arrivals: number[] = [];
  private readonly timeout: number;
  private started = -Infinity;

  constructor(
    private readonly counts: SpeedTestDiagnostics["workers"][ThroughputPhase],
    private readonly run: MeasurementRun,
    phase: ThroughputPhase,
    idleRttMs: number,
  ) {
    this.timeout =
      phase === "download"
        ? Math.max(1000, Math.ceil(8 * idleRttMs))
        : Math.max(2500, Math.ceil(12 * idleRttMs));
    counts.selected = counts.measured = counts.late = 0;
  }

  select(id: string, at: number): void {
    this.counts.selected++;
    this.pending.set(id, at + this.timeout);
    this.updateBoundary();
  }

  dispatch(id: string, at: number): void {
    const deadline = this.pending.get(id);
    if (deadline === undefined || at >= deadline) return;
    this.pending.set(id, at + this.timeout);
    this.updateBoundary();
  }

  payload(id: string, at: number): void {
    const deadline = this.pending.get(id);
    if (deadline === undefined) return;
    this.run.joined();
    this.arrivals.push(at);
    if (at > deadline) this.counts.late++;
    this.started = Math.max(this.started, Math.min(at, deadline));
    this.pending.delete(id);
    this.updateBoundary();
  }

  failed(id: string): void {
    this.run.uploads.failed(id);
    if (this.pending.delete(id)) this.updateBoundary();
  }

  private updateBoundary(): void {
    this.run.workerStart = Math.max(this.started, ...this.pending.values());
  }

  finish(start: number | undefined, at: number, errors: Error[]): void {
    this.counts.measured = this.arrivals.filter(
      (time) => time <= (start ?? -Infinity),
    ).length;
    for (const [id, deadline] of this.pending) {
      if (at >= deadline)
        errors.push(new Error(`${id}: no payload before the phase ended`));
    }
  }
}
