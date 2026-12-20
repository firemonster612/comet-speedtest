import type { NormalizedSamplingConfig } from "../config";
import type {
  SpeedSample,
  StopReason,
  ThroughputPhase,
  ThroughputResult,
} from "../results/resultTypes";
import { type ByteEvent, SampleCollector } from "./sampleCollector";
import { assessRates } from "./steadyState";
import { ArrivalRate, buildWindows, finalBitsPerSecond } from "./windows";

export class MeasurementRun {
  private readonly collector: SampleCollector;
  private readonly clientRate = new ArrivalRate();
  readonly serverRate = new ArrivalRate();
  private restartEnd = -Infinity;
  private payloadStart = -Infinity;

  get workerStart(): number {
    return Math.max(this.payloadStart, this.restartEnd);
  }

  set workerStart(at: number) {
    this.payloadStart = at;
  }

  restartWarmup(until: number): void {
    this.restartEnd = until;
  }
  private clientBytes = 0;
  private readonly receipts: SpeedSample[] = [];
  private startedAt: number;
  private falling = false;
  private server = false;
  stopReason: StopReason | null = null;

  constructor(
    private readonly phase: ThroughputPhase,
    private readonly sampling: NormalizedSamplingConfig,
    private readonly includeRawSamples: boolean,
    private readonly clock: () => number,
  ) {
    this.startedAt = clock();
    this.collector = new SampleCollector(phase, sampling, this.startedAt);
  }

  record(event: ByteEvent): void {
    this.collector.record(event);
    this.clientBytes += event.bytes;
    if (
      event.at >= this.workerStart &&
      event.at >= this.startedAt + this.sampling.warmupMs &&
      event.bytes > 0
    ) {
      this.clientRate.record(event.at, this.clientBytes);
    }
  }

  resetClock(at: number): void {
    this.startedAt = at;
    this.collector.resetClock(at);
  }

  // Keep the entire client timeline so fallback can change clocks without
  // splicing incompatible totals at the switch.
  sample(
    at: number = this.clock(),
    receipt?: (warmup: boolean) => SpeedSample | null,
    limitReached = false,
    capped = false,
  ): SpeedSample | null {
    const client = this.collector.sample(at);
    if (client.startedAtMs < this.workerStart) client.warmup = true;
    this.server = receipt !== undefined;
    const sample = receipt ? receipt(client.warmup) : client;
    if (this.server && sample) {
      if (sample.startedAtMs < this.workerStart) sample.warmup = true;
      this.receipts.push(sample);
    }
    const cap = capped || at - this.startedAt >= this.sampling.capMs;
    // A very short byte-limited transfer may end before two polls.
    if (
      (cap || limitReached) &&
      !this.receipts.some((bin) => bin.warmup === client.warmup)
    ) {
      this.server = false;
    }
    const assessment =
      !this.falling && sample ? assessRates(this.samples(), this.sampling) : null;
    if (assessment === "trend") this.falling = true;
    if (limitReached) this.stopReason = "dataLimit";
    else if (cap) this.stopReason = this.falling ? "trend" : "cap";
    else if (assessment === "stable") this.stopReason = "stable";
    return this.server ? sample : client;
  }

  private samples(): SpeedSample[] {
    return this.server ? this.receipts : this.collector.getSamples();
  }

  finish(budgetReached = false) {
    const budget = budgetReached && this.stopReason !== "dataLimit";
    // A clipped upload can miss part of a rate cycle. Include every server
    // bin after two seconds of receipt bins. Missed polls count as no bin.
    const warmupBins = Math.ceil(2000 / this.sampling.intervalMs);
    const useBins = budget && this.server && this.receipts.length > warmupBins;
    const samples = useBins
      ? this.receipts.map((s, i) => ({
          ...s,
          warmup: i < warmupBins || s.startedAtMs < this.workerStart,
        }))
      : this.samples();
    const windows = buildWindows(this.phase, samples);
    const measuredWindowCount = samples.filter((s) => !s.warmup).length;
    const measuredFromWarmup =
      (this.stopReason === "dataLimit" || this.stopReason === "cap") &&
      measuredWindowCount === 0;
    const rate = useBins ? null : this.server ? this.serverRate : this.clientRate;
    const throughput: ThroughputResult = {
      bitsPerSecond:
        rate?.bitsPerSecond ??
        finalBitsPerSecond(
          measuredFromWarmup ? samples.map((s) => ({ ...s, warmup: false })) : samples,
        ),
      bytesTransferred: samples.reduce((sum, sample) => sum + sample.bytes, 0),
      durationMs: samples.reduce((sum, sample) => sum + sample.durationMs, 0),
      sampleIntervalMs: this.sampling.intervalMs,
      samplesPerWindow: 1,
      measuredWindowCount,
      warmupWindowCount: samples.length - measuredWindowCount,
      windows,
    };
    if (this.includeRawSamples) throughput.samples = samples;
    return {
      throughput,
      windows,
      measuredFromWarmup,
      stopReason: budget ? ("budget" as const) : this.stopReason,
      uploadCounting: this.server ? ("server" as const) : ("client" as const),
    };
  }
}
